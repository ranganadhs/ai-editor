import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('renderApi', {
  getJob: () => ipcRenderer.invoke('job:get'),
  pushFrame: (bytes: ArrayBuffer) => ipcRenderer.invoke('frame:push', bytes),
  done: () => ipcRenderer.invoke('done'),
  fail: (message: string) => ipcRenderer.invoke('fail', message),
  domPreflight: (plan: [string, number[]][], probe: unknown) => ipcRenderer.invoke('dom:preflight', plan, probe),
  domFrame: (req: unknown) => ipcRenderer.invoke('dom:frame', req),
});
