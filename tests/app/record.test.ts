import { describe, expect, it } from 'vitest';
import { RecordController, type BrowserPort, type RecorderPort } from '../../src/app/service/record';

function rig(opts: { startError?: string; loadError?: string } = {}) {
  const log: string[] = [];
  let noticeCb: (m: string) => void = () => {};
  let running = false;
  const recorder: RecorderPort = {
    async start(o) {
      if (opts.startError) throw new Error(opts.startError);
      log.push(`start:${o.name}`);
      running = true;
      return { root: '/projects/r1' };
    },
    async stop() {
      running = false;
      return { root: '/projects/r1', meta: { srcDurationMs: 4200 }, warnings: ['w'] };
    },
    async abort() {
      running = false;
      log.push('abort');
    },
    get status() {
      return { running, elapsedMs: 1000, counts: { clicks: 1, typing: 0, pages: 1 }, recent: [{ t: 10, text: 'Clicked "Go"' }] };
    },
  };
  const browser: BrowserPort = {
    viewport: { width: 1132, height: 724 },
    async loadURL(u) {
      log.push(`load:${u}`);
      if (opts.loadError) throw new Error(opts.loadError);
    },
    goBack: () => void log.push('back'),
    goForward: () => void log.push('forward'),
    reload: () => void log.push('reload'),
    show: (r) => void log.push(`show:${r.width}x${r.height}`),
    hide: () => void log.push('hide'),
    onNotice: (cb) => (noticeCb = cb),
  };
  const created: unknown[] = [];
  const removed: string[] = [];
  const c = new RecordController({
    createPorts: (b) => (created.push(b), { recorder, browser }),
    removeDir: async (p) => void removed.push(p),
  });
  return { c, log, created, removed, notice: (m: string) => noticeCb(m) };
}
const bounds = { x: 24, y: 130, width: 1132, height: 724 };

describe('RecordController', () => {
  it('cannot start before the Record screen has shown the browser', async () => {
    const r = rig();
    await expect(r.c.start({ name: 'x', url: '' })).rejects.toThrow('Open the Record screen first.');
  });

  it('creates the browser once, from the first bounds, and shows or hides it afterwards', async () => {
    const r = rig();
    await r.c.setViewBounds(bounds);
    await r.c.setViewBounds({ ...bounds, width: 1000 });
    await r.c.setViewBounds(null);
    expect(r.created).toEqual([bounds]);
    expect(r.log).toEqual(['show:1132x724', 'show:1000x724', 'hide']);
  });

  it('starts with a trimmed name, loads the normalised url after starting, and reports no error', async () => {
    const r = rig();
    await r.c.setViewBounds(bounds);
    expect(await r.c.start({ name: '  Add a customer ', url: ' localhost:3000/x ' })).toEqual({ root: '/projects/r1', loadError: null });
    expect(r.log.slice(1)).toEqual(['start:Add a customer', 'load:http://localhost:3000/x']);
  });

  it('an empty name becomes "Recording" and an empty url loads nothing', async () => {
    const r = rig();
    await r.c.setViewBounds(bounds);
    await r.c.start({ name: '  ', url: '' });
    expect(r.log.slice(1)).toEqual(['start:Recording']);
  });

  it('a page that fails to load is reported but does not stop the recording; ERR_ABORTED is ignored', async () => {
    const bad = rig({ loadError: 'ERR_NAME_NOT_RESOLVED' });
    await bad.c.setViewBounds(bounds);
    const res = await bad.c.start({ name: 'a', url: 'nope.test' });
    expect(res.loadError).toMatch(/Could not load https:\/\/nope\.test/);
    expect((await bad.c.status()).running).toBe(true);
    const aborted = rig({ loadError: 'ERR_ABORTED (-3)' });
    await aborted.c.setViewBounds(bounds);
    expect((await aborted.c.start({ name: 'a', url: 'x.test' })).loadError).toBeNull();
  });

  it('passes the microphone message through when starting fails (Review Focus 3)', async () => {
    const r = rig({ startError: 'Microphone access is turned off. Open System Settings → Privacy & Security → Microphone.' });
    await r.c.setViewBounds(bounds);
    await expect(r.c.start({ name: 'a', url: '' })).rejects.toThrow(/Microphone access is turned off/);
  });

  it('status adds the viewport and the latest browser notice; a new recording clears the notice', async () => {
    const r = rig();
    await r.c.setViewBounds(bounds);
    r.notice('Google sign-in does not work here.');
    expect(await r.c.status()).toMatchObject({ viewport: { width: 1132, height: 724 }, notice: 'Google sign-in does not work here.', recent: [{ text: 'Clicked "Go"' }] });
    await r.c.start({ name: 'a', url: '' });
    expect((await r.c.status()).notice).toBeNull();
  });

  it('stop returns the duration and warnings', async () => {
    const r = rig();
    await r.c.setViewBounds(bounds);
    await r.c.start({ name: 'a', url: '' });
    expect(await r.c.stop()).toEqual({ root: '/projects/r1', srcDurationMs: 4200, warnings: ['w'] });
  });

  it('discard stops the recorder and deletes the project folder', async () => {
    const r = rig();
    await r.c.setViewBounds(bounds);
    await r.c.start({ name: 'a', url: '' });
    await r.c.discard();
    expect(r.log).toContain('abort');
    expect(r.removed).toEqual(['/projects/r1']);
    await r.c.discard(); // nothing recording: harmless
    expect(r.removed).toEqual(['/projects/r1']);
  });

  it('shutdown keeps the partial recording', async () => {
    const r = rig();
    await r.c.setViewBounds(bounds);
    await r.c.start({ name: 'a', url: '' });
    await r.c.shutdown();
    expect(r.log).toContain('abort');
    expect(r.removed).toEqual([]);
  });
});
