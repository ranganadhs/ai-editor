// Runs inside a hidden window. Records the microphone with MediaRecorder and hands chunks to the main process.
type Command = { type: 'start'; deviceId?: string } | { type: 'stop' };
declare global {
  interface Window {
    audioApi: {
      onCommand(cb: (c: Command) => void): void;
      started(epochMs: number): void;
      chunk(buf: ArrayBuffer): void;
      stopped(): void;
      failed(message: string): void;
    };
  }
}

const api = window.audioApi;
let recorder: MediaRecorder | null = null;
let stream: MediaStream | null = null;
// chunks are sent one after another, so 'stopped' can wait for the final one (it is produced just before onstop)
let pending: Promise<void> = Promise.resolve();

api.onCommand(async (cmd) => {
  if (cmd.type === 'stop') {
    recorder?.stop();
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: cmd.deviceId ? { deviceId: { exact: cmd.deviceId } } : true });
    recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    recorder.onstart = () => api.started(performance.timeOrigin + performance.now());
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) pending = pending.then(async () => api.chunk(await e.data.arrayBuffer()));
    };
    recorder.onstop = () => {
      stream?.getTracks().forEach((t) => t.stop());
      void pending.then(() => api.stopped());
    };
    recorder.start(1000);
  } catch (e) {
    api.failed(e instanceof Error ? `${e.name}: ${e.message}` : String(e));
  }
});

export {};
