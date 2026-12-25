import { describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRecorder } from '../../scripts/build-recorder';
import { PKG_ROOT } from '../../src/config';
import { extractFrames, probe } from '../../src/lib/ffmpeg';
import { projectPaths } from '../../src/project/paths';
import { readEvents, readJson } from '../../src/project/store';
import { ProjectMetaSchema } from '../../src/project/types';

const fixtures = resolve(PKG_ROOT, 'tests', 'recorder', 'fixtures');

interface HarnessResult {
  root: string;
  elapsedMs: number;
  notices: { kind: string; message: string }[];
  page: Record<string, unknown>;
}

async function runHarness(scenario: string): Promise<HarnessResult> {
  const bundle = await buildRecorder(PKG_ROOT);
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const out = await mkdtemp(join(tmpdir(), `dp-harness-${scenario}-`));
  const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
    const child = spawn(electron, [join(bundle, 'harness.cjs'), '--scenario', scenario, '--out', out, '--fixtures', fixtures], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let so = '';
    let se = '';
    child.stdout.on('data', (d) => (so += d));
    child.stderr.on('data', (d) => (se += d));
    child.on('close', (c) => res({ stdout: so, stderr: se, code: c ?? 1 }));
  });
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
  if (code !== 0 || !line) throw new Error(`harness ${scenario} failed (exit ${code}): ${(stderr || stdout).split('\n').slice(-8).join(' | ')}`);
  return JSON.parse(line.slice(7)) as HarnessResult;
}

describe.skipIf(!process.env.RUN_INTEGRATION)('recorder end to end (real Electron)', () => {
  it('basic: click, typing, scrolling and a page change are all recorded, and the project is valid', async () => {
    const r = await runHarness('basic');
    const p = projectPaths(r.root);
    const meta = await readJson(p.meta, ProjectMetaSchema);
    expect(meta.viewport).toMatchObject({ width: 1280, height: 720 });

    const events = await readEvents(p.events);
    const click = events.find((e) => e.type === 'click' && e.selector === 'button#go');
    expect(click).toBeDefined();
    const rect = r.page.buttonRect as { x: number; y: number; width: number; height: number };
    if (click?.type === 'click') {
      expect(click.text).toBe('Add customer');
      expect(click.box).not.toBeNull();
      expect(Math.abs(click.box!.x - rect.x)).toBeLessThanOrEqual(2);
      expect(Math.abs(click.box!.y - rect.y)).toBeLessThanOrEqual(2);
      expect(Math.abs(click.box!.w - rect.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(click.box!.h - rect.height)).toBeLessThanOrEqual(2);
    }
    const start = events.find((e) => e.type === 'type-start');
    const end = events.find((e) => e.type === 'type-end');
    expect(start).toBeDefined();
    expect(end && start && end.t >= start.t).toBe(true);
    expect(events.some((e) => e.type === 'scroll')).toBe(true);
    expect(events.some((e) => e.type === 'move')).toBe(true);
    const nav = events.filter((e) => e.type === 'navigate');
    expect(nav.some((e) => e.type === 'navigate' && e.url.endsWith('page-b.html'))).toBe(true);

    const video = await probe(p.video);
    expect(video).toMatchObject({ width: 1280, height: 720, videoCodec: 'h264' });
    expect(Math.abs(video.durationMs - r.elapsedMs)).toBeLessThanOrEqual(200);
    expect(meta.srcDurationMs).toBe(video.durationMs);
    expect((await probe(p.mic)).hasAudio).toBe(true);

    // the picture must line up with the logged coordinates: the button (x 100..300, y 100..160) is where the log says
    const rgbAt = (xs: number[], y: number): number[] => {
      const buf = execFileSync('ffmpeg', ['-v', 'error', '-ss', '1.0', '-i', p.video, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 50_000_000 });
      return xs.map((x) => buf[(y * video.width + x) * 3]);
    };
    const [leftOutside, insideNearLeft, insideNearRight, rightOutside] = rgbAt([92, 106, 294, 308], 130);
    expect(leftOutside).toBeGreaterThan(250); // white page, left of the button
    expect(insideNearLeft).toBeLessThan(245); // button face
    expect(insideNearRight).toBeLessThan(245); // button face, just inside the right edge
    expect(rightOutside).toBeGreaterThan(250); // white page, right of the button

    // the pipeline from Plan 1 can read what the recorder produced
    expect(await extractFrames(p.video, p.framesDir, meta.viewport, meta.fps)).toBeGreaterThan(20);
  }, 120_000);

  it('static: a 3-second recording of an unchanging page gives a video of at least 2.9 s', async () => {
    const r = await runHarness('static');
    const video = await probe(projectPaths(r.root).video);
    expect(video.durationMs).toBeGreaterThanOrEqual(2900);
  }, 120_000);

  it('popup: a target=_blank link opens in the same view, is logged as a navigation, and the user is told', async () => {
    const r = await runHarness('popup');
    const events = await readEvents(projectPaths(r.root).events);
    expect(events.some((e) => e.type === 'navigate' && e.url.endsWith('page-b.html'))).toBe(true);
    expect(r.notices.some((n) => n.kind === 'popup-redirected')).toBe(true);
  }, 120_000);

  it('mic: a site asking for the microphone is refused', async () => {
    const r = await runHarness('mic');
    expect(String(r.page.title)).toMatch(/^denied/);
  }, 120_000);

  it('iframe: a click inside a cross-origin iframe is logged in viewport coordinates', async () => {
    const r = await runHarness('iframe');
    const events = await readEvents(projectPaths(r.root).events);
    const click = events.find((e) => e.type === 'click' && e.selector === 'button#ib');
    expect(click).toBeDefined();
    const rect = r.page.innerButtonRect as { x: number; y: number; width: number; height: number };
    if (click?.type === 'click') {
      expect(Math.abs(click.x - (rect.x + rect.width / 2))).toBeLessThanOrEqual(3);
      expect(Math.abs(click.y - (rect.y + rect.height / 2))).toBeLessThanOrEqual(3);
    }
  }, 120_000);
});
