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

api.onCommand(async (cmd) => {
  if (cmd.type === 'stop') {
    recorder?.stop();
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: cmd.deviceId ? { deviceId: { exact: cmd.deviceId } } : true });
    recorder = new MediaRecorder(stream, { mimeType: 'audio/webm;codecs=opus' });
    recorder.onstart = () => api.started(performance.timeOrigin + performance.now());
    recorder.ondataavailable = async (e) => {
      if (e.data.size > 0) api.chunk(await e.data.arrayBuffer());
    };
    recorder.onstop = () => {
      stream?.getTracks().forEach((t) => t.stop());
      api.stopped();
    };
    recorder.start(1000);
  } catch (e) {
    api.failed(e instanceof Error ? e.message : String(e));
  }
});

export {};
