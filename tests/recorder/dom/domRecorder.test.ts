import { beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecordingClock } from '../../../src/recorder/clock';
import { DomRecorder } from '../../../src/recorder/dom/domRecorder';
import { FakeCdp } from './fakeCdp';

const START = 1_000_000;
const ev = (offsetMs: number, type = 3) => ({ type, timestamp: START + offsetMs, data: {} });

let cdp: FakeCdp;
let dir: string;
let clock: RecordingClock;
let now: number;
const make = (opts: Partial<ConstructorParameters<typeof DomRecorder>[1]> = {}) =>
  new DomRecorder(cdp, { pageScript: '/*PAGE*/', flushIntervalMs: 10_000, now: () => now, ...opts });
const lines = async () =>
  (await readFile(join(dir, 'events.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

beforeEach(async () => {
  cdp = new FakeCdp();
  dir = join(await mkdtemp(join(tmpdir(), 'dp-domrec-')), 'dom');
  clock = new RecordingClock();
  clock.start(START);
  now = START + 5000;
});

describe('DomRecorder', () => {
  it('start injects the page script, adds the binding and enables Runtime', async () => {
    await make().start({ dir, clock });
    const methods = cdp.calls.map((c) => c.method);
    expect(methods).toContain('Runtime.enable');
    expect(cdp.calls.find((c) => c.method === 'Runtime.addBinding')?.params).toEqual({ name: '__aiEditorDom' });
    const inject = cdp.calls.find((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument');
    expect(String(inject?.params.source)).toContain('/*PAGE*/');
  });

  it('maskSelectors are passed to the page through the options preamble', async () => {
    await make({ maskSelectors: ['.secret', '#token'] }).start({ dir, clock });
    const src = String(cdp.calls.find((c) => c.method === 'Page.addScriptToEvaluateOnNewDocument')?.params.source);
    expect(src).toContain('__aiEditorDomOptions');
    expect(src).toContain('.secret');
    expect(src.indexOf('__aiEditorDomOptions')).toBeLessThan(src.indexOf('/*PAGE*/'));
  });

  it('events are written as {s,t,e} lines with t on the recording clock', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START + 100 });
    cdp.page({ k: 'events', session: 'a', events: [ev(100, 2), ev(350)] });
    await rec.stop();
    expect(await lines()).toEqual([
      { s: 'a', t: 100, e: ev(100, 2) },
      { s: 'a', t: 350, e: ev(350) },
    ]);
  });

  it('two documents make two sessions and the first ends where the second starts', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/1', epochMs: START + 100 });
    cdp.page({ k: 'events', session: 'a', events: [ev(100, 2)] });
    cdp.page({ k: 'start', session: 'b', url: 'http://x/2', epochMs: START + 2000 });
    cdp.page({ k: 'events', session: 'b', events: [ev(2000, 2)] });
    const summary = await rec.stop();
    expect(summary.sessions.map((s) => [s.id, s.startMs, s.endMs])).toEqual([
      ['a', 100, 2000],
      ['b', 2000, 5000],
    ]);
  });

  it('a second events batch for the same session id does not create a session', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.page({ k: 'events', session: 'a', events: [ev(900)] }); // e.g. after history.pushState
    expect((await rec.stop()).sessions).toHaveLength(1);
  });

  it('a blockers message marks the session non-replayable with its reasons; an empty one leaves it replayable', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.page({ k: 'blockers', session: 'a', reasons: ['canvas'], visibleImageUrls: [] });
    cdp.page({ k: 'start', session: 'b', url: 'http://x/2', epochMs: START + 10 });
    cdp.page({ k: 'events', session: 'b', events: [ev(0, 2)] });
    cdp.page({ k: 'events', session: 'b', events: [ev(10, 2)] });
    cdp.page({ k: 'blockers', session: 'b', reasons: [], visibleImageUrls: [] });
    const { sessions } = await rec.stop();
    expect(sessions.find((s) => s.id === 'a')).toMatchObject({ replayable: false, reasons: ['canvas'] });
    expect(sessions.find((s) => s.id === 'b')).toMatchObject({ replayable: true, reasons: [] });
  });

  it('blockers reported at different times are combined: a canvas that was there at any time counts', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.page({ k: 'blockers', session: 'a', reasons: ['canvas'], visibleImageUrls: ['http://x/a.png'] });
    cdp.page({ k: 'blockers', session: 'a', reasons: ['media'], visibleImageUrls: ['http://x/b.png'] });
    cdp.page({ k: 'blockers', session: 'a', reasons: [], visibleImageUrls: [] });
    expect((await rec.stop()).sessions[0]).toMatchObject({ replayable: false, reasons: ['canvas', 'media'] });
  });

  it('visible image urls from different checks are combined', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.page({ k: 'blockers', session: 'a', reasons: [], visibleImageUrls: ['http://x/a.png'] });
    cdp.page({ k: 'blockers', session: 'a', reasons: [], visibleImageUrls: ['http://x/b.png'] });
    for (const url of ['http://x/a.png', 'http://x/b.png']) {
      cdp.emit('Network.requestWillBeSent', { requestId: url, type: 'Image', request: { url } });
      cdp.emit('Network.loadingFailed', { requestId: url, errorText: 'x' });
    }
    expect((await rec.stop()).sessions[0]).toMatchObject({ replayable: false, reasons: ['asset-missing:Image'] });
  });

  it('a session that never produced a full snapshot is not replayable', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'events', session: 'ghost', events: [ev(5)] }); // incremental events from a page that was already running
    cdp.page({ k: 'start', session: 'b', url: 'http://x/', epochMs: START + 20 });
    expect((await rec.stop()).sessions).toMatchObject([
      { id: 'ghost', replayable: false, reasons: ['no-snapshot'] },
      { id: 'b', replayable: false, reasons: ['no-snapshot'] },
    ]);
  });

  it('stop asks the page to send what it has and stop recording, before the binding is removed', async () => {
    cdp.answers.set('Runtime.evaluate', () => {
      cdp.page({ k: 'events', session: 'a', events: [ev(900)] }); // the page's last batch arrives while it is told to stop
      return {};
    });
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    await rec.stop();
    const methods = cdp.calls.map((c) => c.method);
    const evalCall = cdp.calls.find((c) => c.method === 'Runtime.evaluate');
    expect(String(evalCall?.params.expression)).toContain('__aiEditorDomStop');
    expect(methods.indexOf('Runtime.evaluate')).toBeLessThan(methods.indexOf('Runtime.removeBinding'));
    expect((await lines()).map((l) => l.t)).toEqual([0, 900]);
  });

  it('an error message marks the session non-replayable', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.page({ k: 'error', session: 'a', message: 'boom' });
    expect((await rec.stop()).sessions[0]).toMatchObject({ replayable: false, reasons: ['rrweb-error'] });
  });

  it('stop writes sessions.json and reports the event count', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2), ev(10), ev(20)] });
    const summary = await rec.stop();
    expect(summary).toMatchObject({ eventCount: 3, replayable: true });
    const written = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'));
    expect(written.sessions).toEqual(summary.sessions);
  });

  it('nothing is written after stop and the listener is removed', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    await rec.stop();
    cdp.page({ k: 'events', session: 'a', events: [ev(50)] });
    expect(await lines()).toHaveLength(1);
    expect(cdp.listenerCount).toBe(0);
  });

  it('events that arrive before a start message still form a session', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'events', session: 'z', events: [ev(40, 2)] });
    expect((await rec.stop()).sessions).toMatchObject([{ id: 'z', startMs: 40 }]);
  });

  it('a recording with no events reports zero and not replayable', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    expect(await rec.stop()).toEqual({ sessions: [], eventCount: 0, replayable: false });
  });

  it('stop writes assets.json and marks a session non-replayable when a stylesheet could not be saved', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    expect(cdp.calls.map((c) => c.method)).toContain('Network.enable');
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.answers.set('Network.getResponseBody', () => ({ body: Buffer.from('PNG').toString('base64'), base64Encoded: true }));
    cdp.emit('Network.requestWillBeSent', { requestId: 'i', type: 'Image', request: { url: 'http://x/logo.png' } });
    cdp.emit('Network.responseReceived', { requestId: 'i', type: 'Image', response: { url: 'http://x/logo.png', status: 200, mimeType: 'image/png' } });
    cdp.emit('Network.loadingFinished', { requestId: 'i' });
    cdp.emit('Network.requestWillBeSent', { requestId: 'c', type: 'Stylesheet', request: { url: 'http://x/app.css' } });
    cdp.emit('Network.loadingFailed', { requestId: 'c', errorText: 'net::ERR_FAILED' });
    const summary = await rec.stop();
    const index = JSON.parse(await readFile(join(dir, 'assets.json'), 'utf8'));
    expect(Object.keys(index)).toEqual(['http://x/logo.png']);
    expect(summary.sessions[0]).toMatchObject({ replayable: false, reasons: ['asset-missing:Stylesheet'] });
  });

  it('a missing asset of one page does not block another page', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.emit('Network.requestWillBeSent', { requestId: 'c', type: 'Font', request: { url: 'http://x/f.woff2' } });
    cdp.emit('Network.loadingFailed', { requestId: 'c', errorText: 'x' });
    cdp.page({ k: 'start', session: 'b', url: 'http://x/2', epochMs: START + 50 });
    cdp.page({ k: 'events', session: 'b', events: [ev(0, 2)] });
    const { sessions } = await rec.stop();
    expect(sessions.map((s) => [s.id, s.replayable])).toEqual([['a', false], ['b', true]]);
  });

  it('a visible image that could not be saved blocks the session that showed it', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2)] });
    cdp.emit('Network.requestWillBeSent', { requestId: 'm', type: 'Image', request: { url: 'http://x/hero.png' } });
    cdp.emit('Network.loadingFailed', { requestId: 'm', errorText: 'x' });
    cdp.page({ k: 'blockers', session: 'a', reasons: [], visibleImageUrls: ['http://x/hero.png'] });
    expect((await rec.stop()).sessions[0]).toMatchObject({ replayable: false, reasons: ['asset-missing:Image'] });
  });

  it('start enables Page before injecting the script', async () => {
    await make().start({ dir, clock });
    const methods = cdp.calls.map((c) => c.method);
    expect(methods.indexOf('Page.enable')).toBeGreaterThanOrEqual(0);
    expect(methods.indexOf('Page.enable')).toBeLessThan(methods.indexOf('Page.addScriptToEvaluateOnNewDocument'));
  });

  it('stop removes the injected script and the binding so the next recording does not run it twice', async () => {
    cdp.answers.set('Page.addScriptToEvaluateOnNewDocument', () => ({ identifier: '7' }));
    const rec = make();
    await rec.start({ dir, clock });
    await rec.stop();
    expect(cdp.calls.find((c) => c.method === 'Page.removeScriptToEvaluateOnNewDocument')?.params).toEqual({ identifier: '7' });
    expect(cdp.calls.find((c) => c.method === 'Runtime.removeBinding')?.params).toEqual({ name: '__aiEditorDom' });
  });

  it('the same recorder can record twice and the second recording starts clean', async () => {
    const rec = make();
    await rec.start({ dir, clock });
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2), ev(5)] });
    await rec.stop();
    const dir2 = join(dir, '..', 'dom2');
    await rec.start({ dir: dir2, clock });
    cdp.page({ k: 'start', session: 'b', url: 'http://x/2', epochMs: START });
    cdp.page({ k: 'events', session: 'b', events: [ev(0, 2)] });
    const second = await rec.stop();
    expect(second.sessions.map((x) => x.id)).toEqual(['b']);
    expect(second.eventCount).toBe(1);
  });

  it('a failed write does not throw: every session is marked non-replayable instead', async () => {
    const rec = make({ flushIntervalMs: 5 });
    await rec.start({ dir, clock });
    await rm(join(dir, 'events.jsonl'));
    await mkdir(join(dir, 'events.jsonl')); // appending to a folder fails
    cdp.page({ k: 'start', session: 'a', url: 'http://x/', epochMs: START });
    cdp.page({ k: 'events', session: 'a', events: [ev(0, 2), ev(5)] });
    const summary = await rec.stop();
    expect(summary.sessions[0]).toMatchObject({ replayable: false });
    expect(summary.sessions[0].reasons).toContain('write-failed');
    expect(summary.replayable).toBe(false);
  });
});
