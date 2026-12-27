import { beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AssetStore, sessionReplayable } from '../../../src/recorder/dom/assets';
import { FakeCdp } from './fakeCdp';

let cdp: FakeCdp;
let dir: string;
let session: string | null;
const caps = { maxAssetBytes: 1000, maxTotalBytes: 2500 };
const make = async (c = caps) => {
  const store = new AssetStore(cdp, dir, c, () => session);
  await store.attach();
  return store;
};
let n = 0;
/** Plays the browser events of one successful response with the given body. */
async function load(url: string, type: string, body: Buffer | string, opts: { status?: number; mime?: string } = {}) {
  const requestId = `r${++n}`;
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  cdp.answers.set('Network.getResponseBody', (p) => {
    const b = bodies.get(String(p.requestId));
    return b ? { body: b.toString('base64'), base64Encoded: true } : (() => { throw new Error('No data found for resource'); })();
  });
  bodies.set(requestId, buf);
  cdp.emit('Network.requestWillBeSent', { requestId, type, request: { url } });
  cdp.emit('Network.responseReceived', { requestId, type, response: { url, status: opts.status ?? 200, mimeType: opts.mime ?? 'image/png' } });
  cdp.emit('Network.loadingFinished', { requestId });
}
const bodies = new Map<string, Buffer>();

beforeEach(async () => {
  cdp = new FakeCdp();
  dir = await mkdtemp(join(tmpdir(), 'dp-assets-'));
  session = 's1';
  bodies.clear();
});

describe('AssetStore', () => {
  it('attach enables the Network domain', async () => {
    await make();
    expect(cdp.calls.map((c) => c.method)).toContain('Network.enable');
  });

  it('saves an image response and indexes it by absolute URL', async () => {
    const store = await make();
    await load('http://site/logo.png', 'Image', 'PNGDATA');
    const { index, missing } = await store.close();
    expect(missing).toEqual([]);
    const entry = index['http://site/logo.png'];
    expect(entry).toMatchObject({ mime: 'image/png', status: 200 });
    expect(await readFile(join(dir, entry.file), 'utf8')).toBe('PNGDATA');
  });

  it('two identical bodies share one file', async () => {
    const store = await make();
    await load('http://site/a.png', 'Image', 'SAME');
    await load('http://site/b.png', 'Image', 'SAME');
    const { index } = await store.close();
    expect(index['http://site/a.png'].file).toBe(index['http://site/b.png'].file);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('only images, fonts and stylesheets are saved', async () => {
    const store = await make();
    await load('http://site/app.js', 'Script', 'js', { mime: 'text/javascript' });
    await load('http://site/f.woff2', 'Font', 'font', { mime: 'font/woff2' });
    await load('http://site/s.css', 'Stylesheet', 'a{}', { mime: 'text/css' });
    const { index } = await store.close();
    expect(Object.keys(index).sort()).toEqual(['http://site/f.woff2', 'http://site/s.css']);
  });

  it('an asset above maxAssetBytes goes to missing with a reason and is not saved', async () => {
    const store = await make();
    await load('http://site/big.png', 'Image', Buffer.alloc(1001));
    const { index, missing } = await store.close();
    expect(index).toEqual({});
    expect(missing).toEqual([{ url: 'http://site/big.png', type: 'Image', reason: 'too-large', session: 's1' }]);
    expect(await readdir(dir)).toHaveLength(0);
  });

  it('the total cap stops further saves and marks them missing', async () => {
    const store = await make();
    await load('http://site/1.png', 'Image', Buffer.alloc(900, 1));
    await load('http://site/2.png', 'Image', Buffer.alloc(900, 2));
    await load('http://site/3.png', 'Image', Buffer.alloc(900, 3));
    const { index, missing } = await store.close();
    expect(Object.keys(index)).toEqual(['http://site/1.png', 'http://site/2.png']);
    expect(missing).toMatchObject([{ url: 'http://site/3.png', reason: 'total-cap' }]);
  });

  it('data: URLs are ignored', async () => {
    const store = await make();
    await load('data:image/png;base64,AAAA', 'Image', 'x');
    expect(await store.close()).toEqual({ index: {}, missing: [] });
  });

  it('a failed load becomes a missing asset', async () => {
    const store = await make();
    cdp.emit('Network.requestWillBeSent', { requestId: 'f1', type: 'Font', request: { url: 'http://site/f.woff2' } });
    cdp.emit('Network.loadingFailed', { requestId: 'f1', errorText: 'net::ERR_FAILED' });
    const { missing } = await store.close();
    expect(missing).toEqual([{ url: 'http://site/f.woff2', type: 'Font', reason: 'failed:net::ERR_FAILED', session: 's1' }]);
  });

  it('a non-2xx response becomes a missing asset', async () => {
    const store = await make();
    await load('http://site/gone.png', 'Image', 'x', { status: 404 });
    const { index, missing } = await store.close();
    expect(index).toEqual({});
    expect(missing).toMatchObject([{ url: 'http://site/gone.png', reason: 'status-404' }]);
  });

  it('a body that cannot be read becomes a missing asset', async () => {
    const store = await make();
    cdp.emit('Network.requestWillBeSent', { requestId: 'q', type: 'Image', request: { url: 'http://site/q.png' } });
    cdp.emit('Network.responseReceived', { requestId: 'q', type: 'Image', response: { url: 'http://site/q.png', status: 200, mimeType: 'image/png' } });
    cdp.emit('Network.loadingFinished', { requestId: 'q' });
    const { missing } = await store.close();
    expect(missing).toMatchObject([{ url: 'http://site/q.png', reason: 'body-unavailable' }]);
  });

  it('a file: asset with status 0 is accepted', async () => {
    const store = await make();
    await load('file:///tmp/logo.png', 'Image', 'PNG', { status: 0 });
    expect(Object.keys((await store.close()).index)).toEqual(['file:///tmp/logo.png']);
  });

  it('the same URL requested twice is saved once', async () => {
    const store = await make();
    await load('http://site/logo.png', 'Image', 'A');
    await load('http://site/logo.png', 'Image', 'A');
    expect(Object.keys((await store.close()).index)).toHaveLength(1);
  });
});

describe('AssetStore write failures', () => {
  it('an asset that cannot be written becomes a missing asset instead of an error', async () => {
    const blocked = join(dir, 'file-not-a-folder');
    await writeFile(blocked, 'x');
    const store = new AssetStore(cdp, join(blocked, 'assets'), caps, () => session);
    await store.attach();
    await load('http://site/logo.png', 'Image', 'PNG');
    const { index, missing } = await store.close();
    expect(index).toEqual({});
    expect(missing).toMatchObject([{ url: 'http://site/logo.png', reason: 'write-failed' }]);
  });
});

describe('AssetStore redirects', () => {
  it('an asset that was redirected is indexed under both the address the page used and the final one', async () => {
    const store = await make();
    bodies.set('rd', Buffer.from('PNG'));
    cdp.answers.set('Network.getResponseBody', () => ({ body: Buffer.from('PNG').toString('base64'), base64Encoded: true }));
    cdp.emit('Network.requestWillBeSent', { requestId: 'rd', type: 'Image', request: { url: 'http://site/logo' } });
    // the same request continues at its new address
    cdp.emit('Network.requestWillBeSent', { requestId: 'rd', type: 'Image', request: { url: 'http://cdn/logo-v2.png' }, redirectResponse: { url: 'http://site/logo', status: 302 } });
    cdp.emit('Network.responseReceived', { requestId: 'rd', type: 'Image', response: { url: 'http://cdn/logo-v2.png', status: 200, mimeType: 'image/png' } });
    cdp.emit('Network.loadingFinished', { requestId: 'rd' });
    const { index } = await store.close();
    expect(Object.keys(index).sort()).toEqual(['http://cdn/logo-v2.png', 'http://site/logo']);
    expect(index['http://site/logo'].file).toBe(index['http://cdn/logo-v2.png'].file);
  });
});

describe('sessionReplayable', () => {
  const miss = (type: 'Stylesheet' | 'Font' | 'Image' | 'Other', url = 'http://site/x') => ({ url, type, reason: 'failed', session: 's1' });

  it('a clean page is replayable', () => {
    expect(sessionReplayable([], [], [])).toEqual({ replayable: true, reasons: [] });
  });

  it('blocker reasons always block', () => {
    expect(sessionReplayable(['canvas'], [], [])).toEqual({ replayable: false, reasons: ['canvas'] });
  });

  it('a missing stylesheet blocks', () => {
    expect(sessionReplayable([], [], [miss('Stylesheet')])).toEqual({ replayable: false, reasons: ['asset-missing:Stylesheet'] });
  });

  it('a missing font blocks', () => {
    expect(sessionReplayable([], [], [miss('Font')])).toEqual({ replayable: false, reasons: ['asset-missing:Font'] });
  });

  it('a missing image blocks only when visible and listed', () => {
    expect(sessionReplayable([], ['http://site/x'], [miss('Image')])).toEqual({ replayable: false, reasons: ['asset-missing:Image'] });
  });

  it('a missing hidden image only adds a note', () => {
    expect(sessionReplayable([], [], [miss('Image')])).toEqual({ replayable: true, reasons: ['note:http://site/x'] });
  });

  it('other missing assets add a note and do not block', () => {
    expect(sessionReplayable([], [], [miss('Other')]).replayable).toBe(true);
  });

  it('reasons are unique', () => {
    const r = sessionReplayable([], [], [miss('Font', 'http://a'), miss('Font', 'http://b')]);
    expect(r.reasons).toEqual(['asset-missing:Font']);
  });
});
