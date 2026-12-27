import { beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PKG_ROOT } from '../../src/config';
import type { AudioSource } from '../../src/recorder/audio';
import type { FrameSource, PageEventSource } from '../../src/recorder/browserSession';
import type { DomCapture, DomSummary } from '../../src/recorder/dom/domRecorder';
import { DomSessionsFileSchema } from '../../src/project/dom';
import type { RawPageEvent } from '../../src/recorder/eventLog';
import { Recorder, recoverProject, type NavigationSource } from '../../src/recorder/recorder';
import { runCommand } from '../../src/lib/exec';
import { probe } from '../../src/lib/ffmpeg';
import { readEvents, readJson } from '../../src/project/store';
import { ProjectMetaSchema } from '../../src/project/types';

const START = 1_800_000_000_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeFrames implements FrameSource {
  cb: ((e: number, j: Buffer) => void) | null = null;
  async start() {}
  async stop() {}
  onFrame(cb: (e: number, j: Buffer) => void) {
    this.cb = cb;
  }
  emit(epochMs: number, jpeg: Buffer) {
    this.cb?.(epochMs, jpeg);
  }
}
class FakeEvents implements PageEventSource, NavigationSource {
  cb: ((e: RawPageEvent) => void) | null = null;
  nav: ((url: string, epochMs: number) => void) | null = null;
  onEvent(cb: (e: RawPageEvent) => void) {
    this.cb = cb;
  }
  onNavigate(cb: (url: string, epochMs: number) => void) {
    this.nav = cb;
  }
  emit(e: RawPageEvent) {
    this.cb?.(e);
  }
}
class FakeAudio implements AudioSource {
  chunkCb: ((c: Buffer) => void) | null = null;
  constructor(public startEpochMs: number) {}
  async start() {
    return { startEpochMs: this.startEpochMs };
  }
  async stop() {}
  onChunk(cb: (c: Buffer) => void) {
    this.chunkCb = cb;
  }
  emit(c: Buffer) {
    this.chunkCb?.(c);
  }
}

const click = (epochMs: number): RawPageEvent => ({
  epochMs,
  type: 'click',
  x: 10,
  y: 20,
  box: { x: 1, y: 2, w: 30, h: 40 },
  selector: 'button#go',
  text: 'Go',
});

class FakeDom implements DomCapture {
  log: string[] = [];
  failStart = false;
  failStop = false;
  summary: DomSummary = { sessions: [], eventCount: 0, replayable: false };
  /** Called while recording is running, to let a test write files into raw/dom as the real capture would. */
  onStart: ((ctx: { dir: string }) => Promise<void>) | null = null;
  async start(ctx: { dir: string }) {
    this.log.push('dom.start');
    if (this.failStart) throw new Error('dom failed');
    await this.onStart?.(ctx);
  }
  async stop() {
    this.log.push('dom.stop');
    if (this.failStop) throw new Error('dom stop failed');
    return this.summary;
  }
}

async function rig(opts: { micOk?: boolean; micStartOffset?: number; dom?: FakeDom; captureScale?: number } = {}) {
  const baseDir = await mkdtemp(join(tmpdir(), 'dp-rec-'));
  let nowMs = START;
  const frames = new FakeFrames();
  const events = new FakeEvents();
  const audio = new FakeAudio(START + (opts.micStartOffset ?? 200));
  const recorder = new Recorder({
    baseDir,
    frames,
    events,
    nav: events,
    audio,
    dom: opts.dom,
    micAccess: async () => (opts.micOk === false ? { ok: false, message: 'Mic is off. Open System Settings → Privacy & Security → Microphone.' } : { ok: true }),
    now: () => nowMs,
    config: { viewport: { width: 640, height: 360 }, flushIntervalMs: 20, captureScale: opts.captureScale ?? 1 },
  });
  return { baseDir, recorder, frames, events, audio, setNow: (n: number) => (nowMs = n) };
}

describe('Recorder (no media)', () => {
  it('status counts clicks, typing sessions and navigations while running', async () => {
    const r = await rig();
    expect(r.recorder.status.running).toBe(false);
    await r.recorder.start({ name: 'Demo' });
    r.events.emit(click(START + 500));
    r.events.emit(click(START + 900));
    r.events.emit({ epochMs: START + 1000, type: 'type-start', box: null, selector: 'input' });
    r.events.nav?.('https://example.test/b', START + 1500);
    r.setNow(START + 2000);
    const { recent, ...rest } = r.recorder.status;
    expect(rest).toEqual({ running: true, elapsedMs: 2000, counts: { clicks: 2, typing: 1, pages: 1 } });
    // newest first, at most three, in plain words
    expect(recent.map((m) => m.text)).toEqual(['Opened /b', 'Typed into input', 'Clicked "Go"']);
    await r.recorder.abort();
  });

  it('start is refused with the mic message when access is not granted, and no folder is created', async () => {
    const r = await rig({ micOk: false });
    await expect(r.recorder.start({ name: 'Demo' })).rejects.toThrow(/System Settings.*Privacy & Security/s);
    expect(await readdir(r.baseDir)).toEqual([]);
    expect(r.recorder.status.running).toBe(false);
  });

  it('stop without start throws a clear error', async () => {
    const r = await rig();
    await expect(r.recorder.stop()).rejects.toThrow(/not recording/i);
  });

  it('a failing frame write does not leave the recorder stuck as recording (I5)', async () => {
    const r = await rig();
    const { root } = await r.recorder.start({ name: 'Broken' });
    await writeFile(join(root, 'raw', 'frames'), 'not a folder'); // every frame write now fails
    r.frames.emit(START + 100, Buffer.from('x'));
    await sleep(60);
    r.setNow(START + 500);
    await expect(r.recorder.stop()).rejects.toThrow(/frame/i);
    expect(r.recorder.status.running).toBe(false);
    await expect(r.recorder.start({ name: 'Again' })).resolves.toBeDefined();
    await r.recorder.abort();
  });

  it('starts the DOM capture before the frames and stops it on stop', async () => {
    const dom = new FakeDom();
    const r = await rig({ dom });
    const order: string[] = [];
    r.frames.start = async () => void order.push('frames.start');
    dom.onStart = async () => void order.push('dom.start');
    await r.recorder.start({ name: 'Dom' });
    expect(order).toEqual(['dom.start', 'frames.start']);
    await r.recorder.abort();
    expect(dom.log).toEqual(['dom.start', 'dom.stop']);
  });

  it('a failing DOM capture start does not stop the recording: it carries on with the screen recording only', async () => {
    const dom = new FakeDom();
    dom.failStart = true;
    const r = await rig({ dom });
    await expect(r.recorder.start({ name: 'Dom' })).resolves.toBeDefined();
    expect(r.recorder.status.running).toBe(true);
    await r.recorder.abort();
    expect(dom.log).toEqual(['dom.start', 'dom.stop']); // and the half-started capture is cleaned up
  });

  it('recoverProject on a folder with no frames names the folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dp-nothing-'));
    await expect(recoverProject(dir)).rejects.toThrow(`nothing to recover in ${dir}: no frames were saved`);
  });
});

describe.skipIf(!process.env.RUN_INTEGRATION)('Recorder (integration, real ffmpeg)', () => {
  let jpegs: Buffer[] = [];
  let webm: Buffer;
  beforeAll(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dp-rec-media-'));
    for (const c of ['red', 'green', 'blue']) {
      await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=c=${c}:s=640x360`, '-frames:v', '1', join(dir, `${c}.jpg`)]);
      jpegs.push(await readFile(join(dir, `${c}.jpg`)));
    }
    await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.5', '-c:a', 'libopus', join(dir, 'a.webm')]);
    webm = await readFile(join(dir, 'a.webm'));
  }, 60_000);

  it('a full start/stop run yields a project that passes the schemas and probes correctly', async () => {
    const r = await rig({ micStartOffset: 300 });
    const { root } = await r.recorder.start({ name: 'Add a customer', glossary: [{ term: 'Acme Dashboard' }] });
    r.frames.emit(START + 100, jpegs[0]);
    r.frames.emit(START + 1200, jpegs[1]);
    r.events.emit({ epochMs: START + 1000, type: 'navigate', url: '/a' });
    r.events.emit(click(START + 1300));
    r.audio.emit(webm);
    r.setNow(START + 3000);
    const { meta } = await r.recorder.stop();

    expect(await readJson(join(root, 'project.json'), ProjectMetaSchema)).toEqual(meta);
    expect(meta).toMatchObject({ version: 1, name: 'Add a customer', fps: 30, viewport: { width: 640, height: 360, dpr: 1 }, glossary: [{ term: 'Acme Dashboard' }], stages: {} });
    const events = await readEvents(join(root, 'raw', 'events.jsonl'));
    expect(events.map((e) => e.t)).toEqual([1000, 1300]);
    const video = await probe(join(root, 'raw', 'video.mp4'));
    expect(video).toMatchObject({ width: 640, height: 360, videoCodec: 'h264' });
    expect(Math.abs(video.durationMs - 3000)).toBeLessThanOrEqual(100);
    expect(Math.abs(meta.srcDurationMs - video.durationMs)).toBeLessThanOrEqual(100);
    expect(await readdir(join(root, 'raw'))).not.toContain('frames'); // raw frames are deleted once the video exists (I8)
    expect(await readdir(join(root, 'raw'))).not.toContain('frames.jsonl');
    const mic = await probe(join(root, 'raw', 'mic.wav'));
    expect(mic).toMatchObject({ audioSampleRate: 16000, audioChannels: 1 });
    expect(Math.abs(mic.durationMs - 2800)).toBeLessThanOrEqual(200); // 2.5 s of audio padded by the 300 ms start offset
  }, 90_000);

  it('domRecording is true when events were captured, and dpr is the capture scale', async () => {
    const dom = new FakeDom();
    dom.summary = { sessions: [{ id: 'a', url: 'http://x/', startMs: 0, endMs: 1000, replayable: true, reasons: [] }], eventCount: 3, replayable: true };
    const r = await rig({ dom, captureScale: 2 });
    await r.recorder.start({ name: 'Dom meta' });
    r.frames.emit(START + 100, jpegs[0]);
    r.audio.emit(webm);
    r.setNow(START + 1500);
    const { meta, root } = await r.recorder.stop();
    expect(meta).toMatchObject({ domRecording: true, viewport: { width: 640, height: 360, dpr: 2 } });
    expect(await probe(join(root, 'raw', 'video.mp4'))).toMatchObject({ width: 1280, height: 720 });
  }, 60_000);

  it('a DOM capture that failed to start leaves a warning and no domRecording field, and the video is still made', async () => {
    const dom = new FakeDom();
    dom.failStart = true;
    const r = await rig({ dom });
    await r.recorder.start({ name: 'Dom start fails' });
    r.frames.emit(START + 100, jpegs[0]);
    r.audio.emit(webm);
    r.setNow(START + 1500);
    const result = await r.recorder.stop();
    expect(result.warnings.join(' ')).toMatch(/page itself could not be recorded/i);
    expect(result.meta.domRecording).toBeUndefined();
    expect((await probe(join(result.root, 'raw', 'video.mp4'))).videoCodec).toBe('h264');
  }, 60_000);

  it('a DOM capture that fails when stopping still lets the video be made, with a warning', async () => {
    const dom = new FakeDom();
    dom.failStop = true;
    const r = await rig({ dom });
    await r.recorder.start({ name: 'Dom stop fails' });
    r.frames.emit(START + 100, jpegs[0]);
    r.audio.emit(webm);
    r.setNow(START + 1500);
    const result = await r.recorder.stop();
    expect(result.warnings.join(' ')).toMatch(/page itself could not be recorded/i);
    expect(result.meta.domRecording).toBeUndefined();
    expect((await probe(join(result.root, 'raw', 'video.mp4'))).videoCodec).toBe('h264');
  }, 60_000);

  it('domRecording is false when the DOM capture produced no events', async () => {
    const r = await rig({ dom: new FakeDom() });
    await r.recorder.start({ name: 'Dom none' });
    r.frames.emit(START + 100, jpegs[0]);
    r.audio.emit(webm);
    r.setNow(START + 1500);
    expect((await r.recorder.stop()).meta.domRecording).toBe(false);
  }, 60_000);

  it('a recording without a DOM capture has no domRecording field', async () => {
    const r = await rig();
    await r.recorder.start({ name: 'No dom' });
    r.frames.emit(START + 100, jpegs[0]);
    r.audio.emit(webm);
    r.setNow(START + 1500);
    expect((await r.recorder.stop()).meta.domRecording).toBeUndefined();
  }, 60_000);

  it('recoverProject on an old session.json without dpr uses 1', async () => {
    const r = await rig();
    const { root } = await r.recorder.start({ name: 'Old session' });
    r.frames.emit(START + 50, jpegs[0]);
    r.audio.emit(webm);
    await sleep(120);
    await r.recorder.abort();
    const sessionPath = join(root, 'raw', 'session.json');
    const old = JSON.parse(await readFile(sessionPath, 'utf8'));
    delete old.dpr;
    await writeFile(sessionPath, JSON.stringify(old));
    const { meta } = await recoverProject(root);
    expect(meta.viewport.dpr).toBe(1);
  }, 60_000);

  it('recoverProject rebuilds sessions.json from events.jsonl lines, as non-replayable', async () => {
    const dom = new FakeDom();
    dom.onStart = async ({ dir }) => {
      await mkdir(dir, { recursive: true });
      const line = (s: string, t: number) => JSON.stringify({ s, t, e: { type: 3, timestamp: START + t } });
      await writeFile(join(dir, 'events.jsonl'), [line('a', 100), line('a', 900), line('b', 1200), ''].join('\n'));
    };
    const r = await rig({ dom, captureScale: 2 });
    const { root } = await r.recorder.start({ name: 'Crashy dom' });
    r.frames.emit(START + 50, jpegs[0]);
    r.audio.emit(webm);
    await sleep(120);
    await r.recorder.abort();
    const { meta } = await recoverProject(root);
    expect(meta).toMatchObject({ domRecording: true, viewport: { dpr: 2 } });
    const file = DomSessionsFileSchema.parse(JSON.parse(await readFile(join(root, 'raw', 'dom', 'sessions.json'), 'utf8')));
    expect(file.sessions).toEqual([
      { id: 'a', url: '', startMs: 100, endMs: 900, replayable: false, reasons: ['recovered'] },
      { id: 'b', url: '', startMs: 1200, endMs: 1200, replayable: false, reasons: ['recovered'] },
    ]);
  }, 60_000);

  it('events.jsonl contains node ids after stop when the DOM capture saw the clicks', async () => {
    const dom = new FakeDom();
    dom.summary = { sessions: [], eventCount: 1, replayable: true };
    dom.onStart = async ({ dir }) => {
      await mkdir(dir, { recursive: true });
      const line = { s: 'a', t: 1310, e: { type: 3, timestamp: START + 1310, data: { source: 2, type: 2, id: 77 } } };
      await writeFile(join(dir, 'events.jsonl'), JSON.stringify(line) + '\n');
    };
    const r = await rig({ dom });
    const { root } = await r.recorder.start({ name: 'Nodes' });
    r.frames.emit(START + 100, jpegs[0]);
    r.events.emit(click(START + 1300));
    r.audio.emit(webm);
    r.setNow(START + 3000);
    await r.recorder.stop();
    const events = await readEvents(join(root, 'raw', 'events.jsonl'));
    expect(events[0]).toMatchObject({ type: 'click', node: { session: 'a', id: 77 } });
  }, 60_000);

  it('abort then recoverProject rebuilds a valid project from the partial files', async () => {
    const r = await rig({ micStartOffset: 100 });
    const { root } = await r.recorder.start({ name: 'Crashy' });
    r.frames.emit(START + 50, jpegs[0]);
    r.frames.emit(START + 1500, jpegs[2]);
    r.events.emit(click(START + 1600));
    r.audio.emit(webm);
    await sleep(120); // let the incremental writers flush, as they would before a crash
    await r.recorder.abort();
    await expect(readFile(join(root, 'project.json'))).rejects.toThrow();

    const { meta } = await recoverProject(root);
    expect(await readJson(join(root, 'project.json'), ProjectMetaSchema)).toEqual(meta);
    expect(meta.viewport).toMatchObject({ width: 640, height: 360 });
    const video = await probe(join(root, 'raw', 'video.mp4'));
    expect(video.durationMs).toBeGreaterThanOrEqual(2400); // last frame 1500 + 1000 tail, within tolerance
    expect(await readEvents(join(root, 'raw', 'events.jsonl'))).toHaveLength(1);
    expect((await probe(join(root, 'raw', 'mic.wav'))).hasAudio).toBe(true);
  }, 90_000);

  it('a recording with no microphone audio is saved but flagged (I6)', async () => {
    const r = await rig();
    await r.recorder.start({ name: 'Silent' });
    r.frames.emit(START + 100, jpegs[0]);
    r.setNow(START + 1500);
    const result = await r.recorder.stop();
    expect(result.warnings.join(' ')).toMatch(/no microphone audio/i);
    await expect(readFile(join(result.root, 'raw', 'mic.wav'))).rejects.toThrow();
    expect(await readJson(join(result.root, 'project.json'), ProjectMetaSchema)).toEqual(result.meta);
  }, 60_000);

  it('a normal recording has no warnings', async () => {
    const r = await rig();
    await r.recorder.start({ name: 'Fine' });
    r.frames.emit(START + 100, jpegs[0]);
    r.audio.emit(webm);
    r.setNow(START + 1500);
    expect((await r.recorder.stop()).warnings).toEqual([]);
  }, 60_000);

  it('recovery covers the whole narration: a static page with 2.5 s of audio gives a video at least that long (I3)', async () => {
    const r = await rig({ micStartOffset: 100 });
    const { root } = await r.recorder.start({ name: 'Static narration' });
    r.frames.emit(START + 50, jpegs[0]); // the page never changes after this
    r.audio.emit(webm);
    await sleep(120);
    await r.recorder.abort();
    await recoverProject(root);
    const video = await probe(join(root, 'raw', 'video.mp4'));
    expect(video.durationMs).toBeGreaterThanOrEqual(2500);
  }, 90_000);

  it('the CLI has a recover command that rebuilds an interrupted recording (I3)', async () => {
    const r = await rig({ micStartOffset: 100 });
    const { root } = await r.recorder.start({ name: 'Cli recover' });
    r.frames.emit(START + 50, jpegs[1]);
    r.audio.emit(webm);
    await sleep(120);
    await r.recorder.abort();
    const run = (args: string[]) =>
      new Promise<{ code: number; out: string }>((res) => {
        execFile('npx', ['tsx', 'src/cli.ts', ...args], { cwd: PKG_ROOT }, (err, stdout, stderr) =>
          res({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
        );
      });
    const ok = await run(['recover', root]);
    expect(ok.code).toBe(0);
    expect(await readJson(join(root, 'project.json'), ProjectMetaSchema)).toBeDefined();
    const empty = await mkdtemp(join(tmpdir(), 'dp-cli-empty-'));
    const bad = await run(['recover', empty]);
    expect(bad.code).not.toBe(0);
    expect(bad.out).toMatch(/nothing to recover/);
  }, 120_000);
});
