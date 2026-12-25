import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('audioApi', {
  onCommand: (cb: (c: unknown) => void) => ipcRenderer.on('audio:command', (_e, c) => cb(c)),
  started: (epochMs: number) => ipcRenderer.send('rec:audio-started', epochMs),
  chunk: (buf: ArrayBuffer) => ipcRenderer.send('rec:audio-chunk', buf),
  stopped: () => ipcRenderer.send('rec:audio-stopped'),
  failed: (message: string) => ipcRenderer.send('rec:audio-failed', message),
});
