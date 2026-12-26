import { beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildRender } from '../../scripts/build-render';
import { PKG_ROOT } from '../../src/config';
import { type DomSession } from '../../src/project/dom';
import { projectPaths } from '../../src/project/paths';
import type { DomFrameRequest } from '../../src/render/domFrames';
import { runHarness } from '../recorder/helpers';

type Request = DomFrameRequest & { eval?: string; probe?: string };
interface ReplayResult {
  files: string[];
  values: unknown[];
  served: string[];
  blocked: string[];
  logs: string[];
}

async function replay(root: string, requests: Request[]): Promise<ReplayResult> {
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

const W = 1280;
const H = 720;
const rgb = (file: string): Buffer =>
  execFileSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 200_000_000 });
const videoFrame = (video: string, atSec: number, filter: string): Buffer =>
  execFileSync('ffmpeg', ['-v', 'error', '-ss', String(atSec), '-i', video, '-frames:v', '1', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 200_000_000 });

/** Share of pixels (inside a rectangle) whose colour differs noticeably. */
function pctDiff(a: Buffer, b: Buffer, rect = { x: 0, y: 0, w: W, h: H }): number {
  let bad = 0;
  for (let y = rect.y; y < rect.y + rect.h; y++)
    for (let x = rect.x; x < rect.x + rect.w; x++) {
      const i = (y * W + x) * 3;
      if ((Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3 > 48) bad++;
    }
  return bad / (rect.w * rect.h);
}
/** Variance of the Laplacian of the luminance: the standard blur measure. Blurred edges have a weak second derivative, so they score lower. */
function sharpness(buf: Buffer): number {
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

const whole = { x: 0, y: 0, w: W, h: H };
const pageOf = (s: DomSession) => new URL(s.url).pathname.split('/').pop()!;

describe.skipIf(!process.env.RUN_INTEGRATION)('ElectronReplayBackend on the recorded demo app (real Electron)', () => {
  let root: string;
  let video: string;
  let sessions: DomSession[];
  let marks: Record<string, number>;
  /** recording time (ms) of a moment the demo-flow scenario marked */
  const t = (name: string, plus = 0) => marks[name] + plus;
  const sid = (page: string) => sessions.find((s) => pageOf(s) === page)!.id;
  const at = (page: string, srcMs: number, over: Partial<Request> = {}): Request => ({ session: sid(page), srcMs, view: whole, outW: W, outH: H, ...over });

  beforeAll(async () => {
    const r = await runHarness('demo-flow');
    root = r.root;
    const p = projectPaths(root);
    video = p.video;
    sessions = JSON.parse(await readFile(p.domSessions, 'utf8')).sessions;
    const clockStart = (JSON.parse(await readFile(join(root, 'raw', 'session.json'), 'utf8')) as { clockStartEpochMs: number }).clockStartEpochMs;
    marks = Object.fromEntries((r.page.marks as { name: string; epochMs: number }[]).map((m) => [m.name, m.epochMs - clockStart]));
  }, 300_000);

  it('shows the skeleton loaders while the dashboard loads and the real content once it has', async () => {
    const r = await replay(root, [
      at('dashboard.html', t('dashboard-skeleton', 100), { probe: `__replay.doc().querySelectorAll('.skeleton').length` }),
      at('dashboard.html', t('dashboard-loaded'), { probe: `[__replay.doc().querySelectorAll('.skeleton').length, __replay.doc().querySelector('.kpi .value').textContent, !!__replay.doc().querySelector('#chart svg')]` }),
    ]);
    expect(r.values[0]).toBeGreaterThan(5);
    expect(r.values[1]).toEqual([0, '2,481', true]);
  }, 180_000);

  it('the replay matches the recorded video at rest on the loaded dashboard', async () => {
    const r = await replay(root, [at('dashboard.html', t('dashboard-loaded'))]);
    const pixel = videoFrame(video, t('dashboard-loaded') / 1000, `scale=${W}:${H}:flags=bicubic`);
    expect(pctDiff(rgb(r.files[0]), pixel)).toBeLessThan(0.03);
  }, 180_000);

  it('a typed password is masked in the replay, an email is not', async () => {
    const r = await replay(root, [
      at('index.html', t('login-filled'), { probe: `[__replay.doc().getElementById('password').value, __replay.doc().getElementById('email').value, __replay.doc().getElementById('remember').checked]` }),
    ]);
    const [password, email, remember] = r.values[0] as [string, string, boolean];
    expect(password).toMatch(/^\*+$/);
    expect(password).not.toContain('S3cret');
    expect(email).toBe('priya.sharma@acme.test');
    expect(remember).toBe(true);
  }, 180_000);

  it('shows the validation errors on the empty login form', async () => {
    const r = await replay(root, [at('index.html', t('login-errors'), { probe: `[__replay.doc().getElementById('email-err').textContent, __replay.doc().getElementById('password-err').textContent]` })]);
    expect(r.values[0]).toEqual(['Enter a valid email address.', 'Password must be at least 8 characters.']);
  }, 180_000);

  it('replays the dropdown, the modal with its typed values, and the toast after saving', async () => {
    const r = await replay(root, [
      at('dashboard.html', t('notifications-open'), { probe: `__replay.doc().getElementById('notes').classList.contains('open')` }),
      at('students.html', t('modal-filled'), { probe: `[__replay.doc().getElementById('modal-add').classList.contains('open'), __replay.doc().getElementById('s-name').value, __replay.doc().getElementById('s-course').value, __replay.doc().getElementById('r-host').checked]` }),
      at('students.html', t('toast-shown'), { probe: `[__replay.doc().getElementById('modal-add').classList.contains('open'), __replay.doc().getElementById('toast').classList.contains('show'), __replay.doc().getElementById('toast').textContent]` }),
      at('students.html', t('after-save'), { probe: `[__replay.doc().getElementById('modal-add').classList.contains('open'), __replay.doc().getElementById('toast').classList.contains('show')]` }),
    ]);
    expect(r.values[0]).toBe(true);
    expect(r.values[1]).toEqual([true, 'Rahul Verma', 'me', true]);
    expect(r.values[2]).toEqual([false, true, 'Added Rahul Verma']); // saved: the modal closed and the toast appeared
    expect(r.values[3]).toEqual([false, false]); // and a moment later the toast is gone again
  }, 180_000);

  it('replays with the network and disk closed: the logo and avatar come from the saved assets', async () => {
    const r = await replay(root, [at('dashboard.html', t('dashboard-loaded'))]);
    expect(r.served.some((u) => u.endsWith('/img/logo.png'))).toBe(true);
    expect(r.served.some((u) => u.endsWith('/img/avatar.svg'))).toBe(true);
    expect(r.blocked.filter((u) => !u.endsWith('favicon.ico'))).toEqual([]);
    const img = rgb(r.files[0]);
    const i = (36 * W + 36) * 3; // the logo square in the sidebar is indigo
    expect(img[i]).toBeLessThan(120);
    expect(img[i + 2]).toBeGreaterThan(180);
  }, 180_000);

  it('a 5x view of the KPI figures is sharper than the 2x video frame stretched to the same size', async () => {
    const view = { x: 260, y: 190, w: 256, h: 144 };
    const r = await replay(root, [at('dashboard.html', t('dashboard-loaded'), { view })]);
    const pixel = videoFrame(video, t('dashboard-loaded') / 1000, `crop=${view.w * 2}:${view.h * 2}:${view.x * 2}:${view.y * 2},scale=${W}:${H}:flags=bicubic`);
    expect(sharpness(rgb(r.files[0]))).toBeGreaterThan(sharpness(pixel) * 1.3);
  }, 180_000);

  it('a privacy edit applied to the replayed table (replace a name, blur an email) is visible and nothing else moves', async () => {
    const edit = `(()=>{const d=__replay.doc();const row=d.querySelector('#rows tr');row.children[1].textContent='Jane Doe';row.children[2].style.filter='blur(6px)'})()`;
    const r = await replay(root, [
      at('students.html', t('table-loaded'), { probe: `__replay.doc().querySelector('#rows tr').children[1].textContent` }),
      { ...at('students.html', t('table-loaded'), { probe: `__replay.doc().querySelector('#rows tr').children[1].textContent` }), eval: edit },
    ]);
    expect(r.values[0]).toBe('Ananya Iyer'); // the table is sorted by name
    expect(r.values[1]).toBe('Jane Doe');
    const [before, after] = r.files.map(rgb);
    expect(pctDiff(before, after, { x: 330, y: 290, w: 520, h: 50 })).toBeGreaterThan(0.01); // first row: name and email
    expect(pctDiff(before, after, { x: 0, y: 0, w: W, h: 270 })).toBeLessThan(0.001); // header and toolbar unchanged
  }, 180_000);

  it('a seek past the end of a session shows its last state', async () => {
    const s = sessions.find((x) => pageOf(x) === 'settings.html')!;
    const r = await replay(root, [at('settings.html', s.endMs - 50), at('settings.html', s.endMs + 60_000)]);
    expect(pctDiff(rgb(r.files[0]), rgb(r.files[1]))).toBeLessThan(0.005);
  }, 180_000);

  it('no replay window shows a cursor or an inset border: the sidebar corner is the page colour', async () => {
    const r = await replay(root, [at('dashboard.html', t('dashboard-loaded'))]);
    const img = rgb(r.files[0]);
    for (let y = 0; y < 6; y++)
      for (let x = 0; x < 6; x++) {
        const i = (y * W + x) * 3;
        expect(img[i]).toBeLessThan(40); // the sidebar is near-black navy
      }
  }, 180_000);
});
