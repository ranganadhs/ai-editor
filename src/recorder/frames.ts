import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runCommand } from '../lib/exec';
import type { RecordingClock } from './clock';

export interface FrameRef {
  t: number;
  file: string;
}

/** Stores screencast frames on disk as they arrive (plus an index), so a crash keeps what was captured. */
export class FrameRecorder {
  private readonly refs: FrameRef[] = [];
  private chain: Promise<void> = Promise.resolve();
  private firstError: Error | null = null;

  constructor(
    private readonly rawDir: string,
    private readonly clock: RecordingClock,
  ) {}

  get frames(): FrameRef[] {
    return [...this.refs];
  }

  get lastT(): number {
    return this.refs.length ? this.refs[this.refs.length - 1].t : 0;
  }

  add(epochMs: number, jpeg: Buffer): Promise<void> {
    const ref: FrameRef = {
      t: this.clock.toT(epochMs),
      file: `frames/${String(this.refs.length + 1).padStart(6, '0')}.jpg`,
    };
    this.refs.push(ref);
    this.chain = this.chain
      .then(async () => {
        await mkdir(join(this.rawDir, 'frames'), { recursive: true });
        await writeFile(join(this.rawDir, ref.file), jpeg);
        await appendFile(join(this.rawDir, 'frames.jsonl'), JSON.stringify(ref) + '\n');
      })
      .catch((e) => {
        this.firstError ??= e as Error;
      });
    return this.chain;
  }

  /** Waits for pending writes; throws if any frame could not be saved. */
  async close(): Promise<void> {
    await this.chain;
    if (this.firstError) throw new Error(`could not save a video frame: ${this.firstError.message}`);
  }
}

/**
 * ffmpeg concat-demuxer text. The screencast only sends frames when the page changes, so each frame
 * is held until the next one, and the last is held until the end of the recording.
 */
export function buildConcatList(frames: FrameRef[], endMs: number, fps: number): string {
  if (frames.length === 0) throw new Error('no frames were captured in this recording');
  const norm: FrameRef[] = [];
  frames.forEach((fr, i) => {
    const t = i === 0 ? 0 : fr.t;
    const prev = norm[norm.length - 1];
    if (prev && prev.t === t) norm[norm.length - 1] = { ...fr, t };
    else norm.push({ ...fr, t });
  });
  const lines = ['ffconcat version 1.0'];
  norm.forEach((fr, i) => {
    const next = norm[i + 1];
    const durationMs = next ? next.t - fr.t : endMs > fr.t ? endMs - fr.t : 1000 / fps;
    lines.push(`file '${fr.file}'`, `duration ${(durationMs / 1000).toFixed(6)}`);
  });
  lines.push(`file '${norm[norm.length - 1].file}'`);
  return lines.join('\n') + '\n';
}

export async function assembleVideo(
  rawDir: string,
  frames: FrameRef[],
  endMs: number,
  size: { width: number; height: number },
  fps: number,
): Promise<void> {
  const list = join(rawDir, 'frames.concat.txt');
  await writeFile(list, buildConcatList(frames, endMs, fps));
  const r = await runCommand('ffmpeg', [
    '-y', '-f', 'concat', '-safe', '0', '-i', list,
    '-vf', `fps=${fps},scale=${size.width}:${size.height}:flags=bicubic,format=yuv420p`,
    '-t', String(endMs / 1000),
    '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-movflags', '+faststart',
    join(rawDir, 'video.mp4'),
  ]);
  if (r.code === 127) throw new Error('ffmpeg not found; install it with: brew install ffmpeg');
  if (r.code !== 0) throw new Error(`ffmpeg could not assemble the video: ${r.stderr.trim().split('\n').slice(-3).join(' | ')}`);
}
