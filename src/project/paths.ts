import { join, resolve } from 'node:path';

export function projectPaths(root: string) {
  const r = resolve(root);
  return {
    root: r,
    meta: join(r, 'project.json'),
    video: join(r, 'raw', 'video.mp4'),
    mic: join(r, 'raw', 'mic.wav'),
    events: join(r, 'raw', 'events.jsonl'),
    audio16k: join(r, 'work', 'audio16k.wav'),
    whisperOut: join(r, 'work', 'whisper'),
    transcript: join(r, 'work', 'transcript.json'),
    script: join(r, 'work', 'script.json'),
    voiceDir: join(r, 'work', 'voice'),
    voiceManifest: join(r, 'work', 'voice', 'manifest.json'),
    timeMap: join(r, 'work', 'timemap.json'),
    zoomPlan: join(r, 'work', 'zoomplan.json'),
    framesDir: join(r, 'work', 'frames'),
    narration: join(r, 'work', 'narration.wav'),
    renderJob: join(r, 'work', 'render-job.json'),
    outDir: join(r, 'out'),
    final: join(r, 'out', 'final.mp4'),
  };
}
export type ProjectPaths = ReturnType<typeof projectPaths>;
