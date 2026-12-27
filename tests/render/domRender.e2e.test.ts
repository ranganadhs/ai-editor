import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probe } from '../../src/lib/ffmpeg';
import { runCommand } from '../../src/lib/exec';
import type { DomSession } from '../../src/project/dom';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ProjectMetaSchema, type ProjectSettings } from '../../src/project/types';
import { runRender } from '../../src/stages/render';
import { runHarness } from '../recorder/helpers';

const pageOf = (s: DomSession) => new URL(s.url).pathname.split('/').pop()!;

describe.skipIf(!process.env.RUN_INTEGRATION)('render with DOM frames, on the recorded demo app (real Electron)', () => {
  let recorded: string;
  let sessions: DomSession[];
  let marks: Record<string, number>;
  const t = (name: string) => marks[name];
  const sid = (page: string) => sessions.find((s) => pageOf(s) === page)!.id;

  beforeAll(async () => {
    const r = await runHarness('demo-flow');
    recorded = r.root;
    sessions = JSON.parse(await readFile(projectPaths(recorded).domSessions, 'utf8')).sessions;
    const clock = (JSON.parse(await readFile(join(recorded, 'raw', 'session.json'), 'utf8')) as { clockStartEpochMs: number }).clockStartEpochMs;
    marks = Object.fromEntries((r.page.marks as { name: string; epochMs: number }[]).map((m) => [m.name, m.epochMs - clock]));
  }, 300_000);

  /** A copy of the recording made render-ready: one beat of `lengthMs` from `srcStart`, with a zoom plan of (output ms, scale) keyframes. */
  async function project(o: { srcStart: number; lengthMs: number; zoom?: [number, number][]; settings?: ProjectSettings }) {
    const root = await mkdtemp(join(tmpdir(), 'dp-domrender-'));
    await cp(recorded, root, { recursive: true });
    const p = projectPaths(root);
    const meta = await readJson(p.meta, ProjectMetaSchema);
    await writeJson(p.meta, { ...meta, settings: o.settings });
    await mkdir(p.voiceDir, { recursive: true });
    const sine = await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', `sine=frequency=330:duration=${Math.ceil(o.lengthMs / 1000) + 1}:sample_rate=24000`, '-ac', '1', join(p.voiceDir, '0.wav')]);
    expect(sine.code).toBe(0);
    await writeJson(p.voiceManifest, { beats: [{ id: 0, file: '0.wav', durationMs: o.lengthMs }] });
    await writeJson(p.timeMap, {
      segments: [{ kind: 'beat', beatId: 0, srcStart: o.srcStart, srcEnd: o.srcStart + o.lengthMs, outStart: 0, outEnd: o.lengthMs, speed: 1, hold: 0 }],
      totalOutMs: o.lengthMs,
    });
    const c = { cx: 390, cy: 240 };
    await writeJson(p.zoomPlan, { keyframes: (o.zoom ?? []).map(([tt, scale]) => ({ t: tt, scale, ...(scale === 1 ? { cx: 640, cy: 360 } : c) })), crossfades: [] });
    return { root, p };
  }
  const render = async (root: string) => {
    const logs: string[] = [];
    const out = await runRender(root, undefined, undefined, (l) => logs.push(l));
    return { out, logs };
  };
  const zoomIn: [number, number][] = [[0, 1], [300, 3], [1200, 3], [1500, 1]];
  const served = (logs: string[]) => Number(/served=(\d+)/.exec(logs.join('\n'))?.[1]);
  const windows = (logs: string[]) => Number(/windows=(\d+)/.exec(logs.join('\n'))?.[1]);

  it('a zoomed span of a replayable page is drawn from the replay', async () => {
    const { root } = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1500, zoom: zoomIn });
    const { out, logs } = await render(root);
    expect(logs).toContain(`SOURCE ${sid('dashboard.html')} dom`);
    expect(served(logs)).toBeGreaterThan(10);
    expect(logs.join('\n')).toMatch(/fellBack=0/);
    expect(await probe(out)).toMatchObject({ width: 1280, height: 720, videoCodec: 'h264', hasAudio: true });
  }, 600_000);

  it('the zoomed frame from the replay matches the same frame from the recorded video', async () => {
    const a = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1500, zoom: zoomIn });
    const b = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1500, zoom: zoomIn, settings: { source: 'pixel' } });
    const [ra, rb] = [await render(a.root), await render(b.root)];
    const small = (file: string) =>
      execFileSync('ffmpeg', ['-v', 'error', '-ss', '0.7', '-i', file, '-frames:v', '1', '-vf', 'scale=320:180:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 50_000_000 });
    const [x, y] = [small(ra.out), small(rb.out)];
    let bad = 0;
    for (let i = 0; i < x.length; i += 3) if ((Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2])) / 3 > 48) bad++;
    expect(bad / (x.length / 3)).toBeLessThan(0.06);
  }, 900_000);

  it('source pixel makes no replay requests at all', async () => {
    const { root } = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1500, zoom: zoomIn, settings: { source: 'pixel' } });
    const { out, logs } = await render(root);
    expect(logs.filter((l) => l.startsWith('SOURCE '))).toEqual([]);
    expect(served(logs)).toBe(0);
    expect(windows(logs)).toBe(0);
    expect((await probe(out)).videoCodec).toBe('h264');
  }, 600_000);

  it('a render with no zoomed span opens no replay window', async () => {
    const { root } = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1200 });
    const { logs } = await render(root);
    expect(logs.filter((l) => l.startsWith('SOURCE '))).toEqual([]);
    expect(windows(logs)).toBe(0);
  }, 600_000);

  it('a zoom of 2x or less at standard quality does not need the replay (the 2x video is as sharp)', async () => {
    const { root } = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1500, zoom: [[0, 1], [300, 2], [1200, 2], [1500, 1]] });
    const { logs } = await render(root);
    expect(windows(logs)).toBe(0);
  }, 600_000);

  it('a page with a canvas is rendered from the video even when zoomed', async () => {
    // stay inside the analytics page session: the next page (settings) can be replayed
    const analytics = sessions.find((x) => pageOf(x) === 'analytics.html')!;
    const { root } = await project({ srcStart: analytics.startMs + 300, lengthMs: 700, zoom: [[0, 1], [200, 3], [500, 3], [700, 1]] });
    const { out, logs } = await render(root);
    expect(logs.filter((l) => l.startsWith('SOURCE '))).toEqual([]);
    expect(windows(logs)).toBe(0);
    expect((await probe(out)).durationMs).toBeGreaterThan(600);
  }, 600_000);

  it('high quality renders at twice the size and uses the replay from a mild zoom', async () => {
    const { root } = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1500, zoom: [[0, 1], [300, 1.5], [1200, 1.5], [1500, 1]], settings: { quality: 'high' } });
    const { out, logs } = await render(root);
    expect(await probe(out)).toMatchObject({ width: 2560, height: 1440 });
    expect(logs).toContain(`SOURCE ${sid('dashboard.html')} dom`);
  }, 600_000);

  it('when every replay fails the render still finishes, from the recorded video', async () => {
    process.env.AI_EDITOR_DOM_FAIL = '1';
    try {
      const { root } = await project({ srcStart: t('dashboard-loaded'), lengthMs: 1500, zoom: zoomIn });
      const { out, logs } = await render(root);
      expect(logs).toContain(`SOURCE ${sid('dashboard.html')} pixel`);
      expect(served(logs)).toBe(0);
      expect(await probe(out)).toMatchObject({ width: 1280, height: 720, videoCodec: 'h264', hasAudio: true });
    } finally {
      delete process.env.AI_EDITOR_DOM_FAIL;
    }
  }, 600_000);
});
