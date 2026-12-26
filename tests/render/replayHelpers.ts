import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRender } from '../../scripts/build-render';
import { PKG_ROOT } from '../../src/config';
import type { DomFrameRequest } from '../../src/render/domFrames';

// Shared by the replay end-to-end tests: run the replay harness in a real Electron, and measure what it drew.
export type Request = DomFrameRequest & { eval?: string; probe?: string };
export interface ReplayResult {
  /** one per request: the image file, or null when that capture failed (see `errors`) */
  files: (string | null)[];
  errors: (string | null)[];
  values: unknown[];
  served: string[];
  blocked: string[];
  logs: string[];
}

export async function replay(root: string, requests: Request[]): Promise<ReplayResult> {
  const bundle = await buildRender(PKG_ROOT);
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const dir = await mkdtemp(join(tmpdir(), 'dp-replay-'));
  const reqFile = join(dir, 'requests.json');
  await writeFile(reqFile, JSON.stringify(requests));
  const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
    const child = spawn(electron, [join(bundle, 'replay-harness.cjs'), '--root', root, '--out', join(dir, 'out'), '--requests', reqFile], { stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    let se = '';
    child.stdout.on('data', (d) => (so += d));
    child.stderr.on('data', (d) => (se += d));
    child.on('close', (c) => res({ stdout: so, stderr: se, code: c ?? 1 }));
  });
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
  if (code !== 0 || !line) throw new Error(`replay harness failed (exit ${code}): ${(stderr || stdout).split('\n').slice(-8).join(' | ')}`);
  return JSON.parse(line.slice(7)) as ReplayResult;
}

export const W = 1280;
export const H = 720;
export const rgb = (file: string | null): Buffer =>
  execFileSync('ffmpeg', ['-v', 'error', '-i', file ?? (() => { throw new Error('that capture failed'); })(), '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 200_000_000 });
export const videoFrame = (video: string, atSec: number, filter: string): Buffer =>
  execFileSync('ffmpeg', ['-v', 'error', '-ss', String(atSec), '-i', video, '-frames:v', '1', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 200_000_000 });

/** Share of pixels (inside a rectangle) whose colour differs noticeably. */
export function pctDiff(a: Buffer, b: Buffer, rect = { x: 0, y: 0, w: W, h: H }): number {
  let bad = 0;
  for (let y = rect.y; y < rect.y + rect.h; y++)
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const i = (y * W + x) * 3;
      if ((Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3 > 48) bad++;
    }
  return bad / (rect.w * rect.h);
}
/** Variance of the Laplacian of the luminance: the standard blur measure. Blurred edges have a weak second derivative, so they score lower. */
export function sharpness(buf: Buffer): number {
  const lum = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) lum[i] = 0.299 * buf[i * 3] + 0.587 * buf[i * 3 + 1] + 0.114 * buf[i * 3 + 2];
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < H - 1; y++)
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const lap = lum[i - 1] + lum[i + 1] + lum[i - W] + lum[i + W] - 4 * lum[i];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

