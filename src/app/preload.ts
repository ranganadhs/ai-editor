import { contextBridge, ipcRenderer } from 'electron';
import { buildApi, type JobEvent } from './api';

contextBridge.exposeInMainWorld(
  'api',
  buildApi(
    (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    (channel, cb) => {
      const listener = (_e: unknown, event: JobEvent) => cb(event);
      ipcRenderer.on(channel, listener);
      return () => void ipcRenderer.removeListener(channel, listener);
    },
  ),
);
