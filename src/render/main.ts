import { app, BrowserWindow, ipcMain } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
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
let ffmpeg: ChildProcess;
let ffmpegStderr = '';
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
      outFile,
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
    if (!stdin.write(Buffer.from(bytes))) await once(stdin, 'drain');
  });
  ipcMain.handle('done', async () => {
    ffmpeg.stdin!.end();
    const code = await exited;
    if (code !== 0) fail(`ffmpeg exited with code ${code}`, code);
    app.exit(0);
  });
  ipcMain.handle('fail', (_e, message: string) => fail(`render page error: ${message}`));

  void exited.then((code) => {
    if (code !== 0) fail(`ffmpeg stopped early (code ${code})`, code);
  });
  win.loadFile(join(__dirname, 'page.html'));
});
