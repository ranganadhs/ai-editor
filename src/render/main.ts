import { app, BrowserWindow, ipcMain } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { RenderJob } from '../core/compositor';

const arg = (name: string): string => {
  const i = process.argv.indexOf(name);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing ${name}`);
  return process.argv[i + 1];
};

const job: RenderJob = JSON.parse(readFileSync(arg('--job'), 'utf8'));
const outFile = arg('--out');
const audioFile = arg('--audio');
// ffmpeg writes to a temp file; it replaces the real output only after it finished cleanly,
// so a failed render never destroys the previous good video.
const partialFile = `${outFile.replace(/\.mp4$/, '')}.partial.mp4`;
const INITIAL_TIMEOUT_MS = 120_000;
const FRAME_TIMEOUT_MS = 60_000;
let watchdog: NodeJS.Timeout | undefined;
const arm = (ms: number) => {
  if (watchdog) clearTimeout(watchdog);
  watchdog = setTimeout(() => fail(`render stalled: no progress for ${ms / 1000}s`), ms);
};
let ffmpeg: ChildProcess;
let ffmpegStderr = '';
let framesPushed = 0;
const totalFrameCount = Math.ceil((job.totalOutMs * job.fps) / 1000);
let exited: Promise<number>;

function startFfmpeg() {
  ffmpeg = spawn(
    'ffmpeg',
    [
      '-y',
      '-f', 'image2pipe', '-framerate', String(job.fps), '-c:v', 'mjpeg', '-i', '-',
      '-i', audioFile,
      '-map', '0:v', '-map', '1:a',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18',
      '-c:a', 'aac',
      partialFile,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'] },
  );
  ffmpeg.stderr!.on('data', (d) => (ffmpegStderr += d));
  ffmpeg.stdin!.on('error', () => {});
  exited = new Promise((resolve) => {
    ffmpeg.on('error', (err: NodeJS.ErrnoException) => {
      ffmpegStderr += err.code === 'ENOENT' ? 'ffmpeg not found; install it with: brew install ffmpeg' : String(err);
      resolve(127);
    });
    ffmpeg.on('close', (code) => resolve(code ?? 1));
  });
}

function fail(message: string, code = 1): never {
  if (watchdog) clearTimeout(watchdog);
  ffmpeg?.kill('SIGKILL');
  rmSync(partialFile, { force: true });
  process.stderr.write(`${message}\n${ffmpegStderr.split('\n').slice(-6).join('\n')}\n`);
  app.exit(code);
  throw new Error(message);
}

app.dock?.hide();
app.whenReady().then(() => {
  startFfmpeg();
  const win = new BrowserWindow({
    show: false,
    width: job.viewport.width,
    height: job.viewport.height,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      backgroundThrottling: false,
    },
  });

  ipcMain.handle('job:get', () => job);
  ipcMain.handle('frame:push', async (_e, bytes: ArrayBuffer) => {
    const stdin = ffmpeg.stdin!;
    arm(FRAME_TIMEOUT_MS);
    framesPushed++;
    if (framesPushed % 15 === 0 || framesPushed === totalFrameCount) process.stderr.write(`PROGRESS ${framesPushed} ${totalFrameCount}\n`);
    if (!stdin.write(Buffer.from(bytes))) {
      const stopped = await Promise.race([once(stdin, 'drain').then(() => false), exited.then(() => true)]);
      if (stopped) fail('ffmpeg stopped while frames were still being sent');
    }
  });
  ipcMain.handle('done', async () => {
    ffmpeg.stdin!.end();
    const code = await exited;
    if (code !== 0) fail(`ffmpeg exited with code ${code}`, code);
    if (watchdog) clearTimeout(watchdog);
    renameSync(partialFile, outFile);
    app.exit(0);
  });
  ipcMain.handle('fail', (_e, message: string) => fail(`render page error: ${message}`));

  void exited.then((code) => {
    if (code !== 0) fail(`ffmpeg stopped early (code ${code})`, code);
  });
  win.webContents.on('render-process-gone', (_e, details) => fail(`render process gone: ${details.reason}`));
  win.webContents.on('did-fail-load', (_e, _code, description) => fail(`render page failed to load: ${description}`));
  arm(INITIAL_TIMEOUT_MS);
  win.loadFile(join(__dirname, 'page.html'));
});
