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
