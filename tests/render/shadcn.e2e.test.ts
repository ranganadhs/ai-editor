import { beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { probe } from '../../src/lib/ffmpeg';
import { projectPaths } from '../../src/project/paths';
import type { DomSession } from '../../src/project/dom';
import { runHarness } from '../recorder/helpers';
import { H, pctDiff, replay, rgb, sharpness, videoFrame, W } from './replayHelpers';

/**
 * The real-world check: record, then replay, a public and heavy site (the shadcn/ui authentication and dashboard examples).
 * Needs the network, so it only runs with RUN_NETWORK=1 as well as RUN_INTEGRATION=1.
 */
describe.skipIf(!process.env.RUN_INTEGRATION || !process.env.RUN_NETWORK)('a real site: ui.shadcn.com examples (real Electron, network)', () => {
  let root: string;
  let sessions: DomSession[];
  let marks: Record<string, number>;
  const whole = { x: 0, y: 0, w: W, h: H };

  beforeAll(async () => {
    const r = await runHarness('shadcn-flow');
    root = r.root;
    sessions = JSON.parse(await readFile(projectPaths(root).domSessions, 'utf8')).sessions;
    const clock = (JSON.parse(await readFile(join(root, 'raw', 'session.json'), 'utf8')) as { clockStartEpochMs: number }).clockStartEpochMs;
    marks = Object.fromEntries((r.page.marks as { name: string; epochMs: number }[]).map((m) => [m.name, m.epochMs - clock]));
  }, 300_000);

  const session = (fragment: string) => sessions.find((s) => s.url.includes(fragment))!;

  it('records both pages as replayable page sessions with a 2x video', async () => {
    expect(sessions.map((s) => new URL(s.url).pathname)).toEqual(['/examples/authentication', '/examples/dashboard']);
    for (const s of sessions) expect(s, s.url).toMatchObject({ replayable: true, reasons: [] });
    expect(await probe(projectPaths(root).video)).toMatchObject({ width: 2560, height: 1440 });
  });

  it('replays each page like the recorded video shows it (real fonts, images and animation)', async () => {
    const video = projectPaths(root).video;
    const moments: [string, string][] = [['authentication', 'auth-typed'], ['dashboard', 'dashboard-scrolled']];
    for (const [page, mark] of moments) {
      const s = session(page);
      const at = Math.min(marks[mark], s.endMs - 50);
      const r = await replay(root, [{ session: s.id, srcMs: at, view: whole, outW: W, outH: H }]);
      const diff = pctDiff(rgb(r.files[0]), videoFrame(video, at / 1000, `scale=${W}:${H}:flags=bicubic`));
      expect(diff, `${page} differs from the video by ${(diff * 100).toFixed(1)}%`).toBeLessThan(0.05);
      expect(r.served.length, `${page}: assets served from the recording`).toBeGreaterThan(0);
    }
  }, 300_000);

  it('a 5x view of the dashboard is sharper than the video frame stretched to the same size', async () => {
    const video = projectPaths(root).video;
    const s = session('dashboard');
    const at = Math.min(marks['dashboard-shown'], s.endMs - 50);
    const view = { x: 300, y: 100, w: 256, h: 144 };
    const r = await replay(root, [{ session: s.id, srcMs: at, view, outW: W, outH: H }]);
    const pixel = videoFrame(video, at / 1000, `crop=${view.w * 2}:${view.h * 2}:${view.x * 2}:${view.y * 2},scale=${W}:${H}:flags=bicubic`);
    expect(sharpness(rgb(r.files[0]))).toBeGreaterThan(sharpness(pixel) * 1.2);
  }, 300_000);
});
