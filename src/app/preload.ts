import { contextBridge, ipcRenderer } from 'electron';
import { buildApi } from './api';

contextBridge.exposeInMainWorld(
  'api',
  buildApi(
    (channel, ...args) => ipcRenderer.invoke(channel, ...args),
    (channel, cb) => {
      const listener = (_e: unknown, event: unknown) => cb(event as never);
      ipcRenderer.on(channel, listener);
      return () => void ipcRenderer.removeListener(channel, listener);
    },
  ),
);
