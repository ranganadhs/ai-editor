import { mkdir, readdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { TimeMap, VoiceManifest } from '../project/types';
import { runCommand } from './exec';

export interface ProbeResult {
  durationMs: number;
  width: number;
  height: number;
  hasAudio: boolean;
  videoCodec: string;
  audioSampleRate: number | null;
  audioChannels: number | null;
}

export async function probe(file: string, run: typeof runCommand = runCommand): Promise<ProbeResult> {
  const r = await run('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', file]);
  if (r.code === 127) throw new Error('ffprobe not found; install it with: brew install ffmpeg');
  if (r.code !== 0) throw new Error(`ffprobe failed for ${file}: ${r.stderr.trim()}`);
  const info = JSON.parse(r.stdout) as {
    streams: { codec_type: string; codec_name?: string; width?: number; height?: number; sample_rate?: string; channels?: number }[];
    format: { duration?: string };
  };
  const v = info.streams.find((s) => s.codec_type === 'video');
  const a = info.streams.find((s) => s.codec_type === 'audio');
  return {
    durationMs: Math.round(Number(info.format.duration ?? 0) * 1000),
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    hasAudio: !!a,
    videoCodec: v?.codec_name ?? '',
    audioSampleRate: a?.sample_rate ? Number(a.sample_rate) : null,
    audioChannels: a?.channels ?? null,
  };
}

export interface NarrationPlacement {
  file: string;
  outStartMs: number;
}

/** Builds the ffmpeg filter that places each narration clip at its output time and pads to `totalOutMs`. */
export function narrationFilter(
  placements: NarrationPlacement[],
  totalOutMs: number,
): { inputs: string[]; filter: string } {
  const sec = totalOutMs / 1000;
  if (placements.length === 0) {
    return { inputs: [], filter: `anullsrc=r=24000:cl=mono:d=${sec}` };
  }
  const delays = placements.map((p, i) => {
    const ms = Math.round(p.outStartMs);
    return `[${i}:a]adelay=${ms}|${ms}[a${i}]`;
  });
  const labels = placements.map((_, i) => `[a${i}]`).join('');
  const mix = `${labels}amix=inputs=${placements.length}:normalize=0,apad,atrim=0:${sec}[out]`;
  return { inputs: placements.map((p) => p.file), filter: `${delays.join(';')};${mix}` };
}

export async function buildNarrationTrack(
  args: { manifest: VoiceManifest; timeMap: TimeMap; totalOutMs: number; voiceDir: string; outPath: string },
  run: typeof runCommand = runCommand,
): Promise<void> {
  const placements: NarrationPlacement[] = [];
  for (const beat of args.manifest.beats) {
    const seg = args.timeMap.segments.find((s) => s.kind === 'beat' && s.beatId === beat.id);
    if (!seg) {
      throw new Error(
        `voice beat ${beat.id} has no place in the time map; rebuild it with: ai-editor process <project> --from retime`,
      );
    }
    placements.push({ file: join(args.voiceDir, beat.file), outStartMs: seg.outStart });
  }
  const { inputs, filter } = narrationFilter(placements, args.totalOutMs);
  await mkdir(dirname(args.outPath), { recursive: true });
  const ffArgs =
    inputs.length === 0
      ? ['-y', '-f', 'lavfi', '-i', filter, '-c:a', 'pcm_s16le', args.outPath]
      : [
          '-y',
          ...inputs.flatMap((f) => ['-i', f]),
          '-filter_complex',
          filter,
          '-map',
          '[out]',
          '-c:a',
          'pcm_s16le',
          args.outPath,
        ];
  const r = await run('ffmpeg', ffArgs);
  if (r.code === 127) throw new Error('ffmpeg not found; install it with: brew install ffmpeg');
  if (r.code !== 0) throw new Error(`ffmpeg could not build the narration track: ${r.stderr.trim().split('\n').slice(-3).join(' | ')}`);
}

/** Extracts constant-rate JPEG frames (000001.jpg, ...) scaled to the viewport; returns the frame count. */
export async function extractFrames(
  video: string,
  framesDir: string,
  viewport: { width: number; height: number },
  fps: number,
  run: typeof runCommand = runCommand,
): Promise<number> {
  await rm(framesDir, { recursive: true, force: true });
  await mkdir(framesDir, { recursive: true });
  const r = await run('ffmpeg', [
    '-y',
    '-i',
    video,
    '-vf',
    `fps=${fps},scale=${viewport.width}:${viewport.height}`,
    '-q:v',
    '2',
    join(framesDir, '%06d.jpg'),
  ]);
  if (r.code === 127) throw new Error('ffmpeg not found; install it with: brew install ffmpeg');
  if (r.code !== 0) throw new Error(`ffmpeg could not extract frames from ${video}: ${r.stderr.trim().split('\n').slice(-3).join(' | ')}`);
  return (await readdir(framesDir)).filter((f) => f.endsWith('.jpg')).length;
}
