import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from './ipc';

contextBridge.exposeInMainWorld('recorderApi', {
  start: (opts: { url: string; name: string }) => ipcRenderer.invoke(IPC.start, opts),
  stop: () => ipcRenderer.invoke(IPC.stop),
  status: () => ipcRenderer.invoke(IPC.status),
  go: (url: string) => ipcRenderer.invoke(IPC.go, url),
  back: () => ipcRenderer.invoke(IPC.back),
  forward: () => ipcRenderer.invoke(IPC.forward),
  reload: () => ipcRenderer.invoke(IPC.reload),
  reveal: (path: string) => ipcRenderer.invoke(IPC.reveal, path),
  onNotice: (cb: (n: { kind: string; message: string }) => void) => ipcRenderer.on(IPC.notice, (_e, n) => cb(n)),
});
