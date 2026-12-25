import { BrowserWindow, ipcMain } from 'electron';
import { describeMicError, type AudioSource } from './audio';

/** Main-process side of microphone capture: a hidden window that runs MediaRecorder (audio-renderer.ts). */
export class ElectronAudioSource implements AudioSource {
  private win: BrowserWindow | null = null;
  private chunkCb: ((c: Buffer) => void) | null = null;

  constructor(private readonly opts: { preloadPath: string; htmlPath: string; deviceId?: string }) {}

  onChunk(cb: (chunk: Buffer) => void): void {
    this.chunkCb = cb;
  }

  async start(): Promise<{ startEpochMs: number }> {
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        preload: this.opts.preloadPath,
        contextIsolation: true,
        partition: 'ai-editor-audio',
        backgroundThrottling: false,
      },
    });
    this.win = win;
    const ses = win.webContents.session;
    ses.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
    ses.setPermissionCheckHandler((_wc, permission) => permission === 'media');
    const mine = (e: { sender: Electron.WebContents }) => e.sender === win.webContents;

    const started = new Promise<{ startEpochMs: number }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('the microphone did not start within 10 seconds')), 10_000);
      ipcMain.on('rec:audio-started', (e, epochMs: number) => {
        if (!mine(e)) return;
        clearTimeout(timer);
        resolve({ startEpochMs: epochMs });
      });
      ipcMain.on('rec:audio-failed', (e, message: string) => {
        if (!mine(e)) return;
        clearTimeout(timer);
        reject(new Error(describeMicError(message)));
      });
    });
    ipcMain.on('rec:audio-chunk', (e, buf: ArrayBuffer) => {
      if (mine(e)) this.chunkCb?.(Buffer.from(buf));
    });
    await win.loadFile(this.opts.htmlPath);
    win.webContents.send('audio:command', { type: 'start', deviceId: this.opts.deviceId });
    return started;
  }

  async stop(): Promise<void> {
    const win = this.win;
    if (!win || win.isDestroyed()) return;
    const stopped = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 5_000);
      ipcMain.once('rec:audio-stopped', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    win.webContents.send('audio:command', { type: 'stop' });
    await stopped;
    win.destroy();
    this.win = null;
    ipcMain.removeAllListeners('rec:audio-started');
    ipcMain.removeAllListeners('rec:audio-failed');
    ipcMain.removeAllListeners('rec:audio-chunk');
  }
}
