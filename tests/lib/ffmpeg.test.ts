import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildNarrationTrack, extractFrames, narrationFilter } from '../../src/lib/ffmpeg';
import type { TimeMap, VoiceManifest } from '../../src/project/types';

describe('narrationFilter', () => {
  it('emits adelay=1500|1500 for a beat placed at 1500 ms', () => {
    const { inputs, filter } = narrationFilter([{ file: '/v/0.wav', outStartMs: 1500 }], 10_000);
    expect(inputs).toEqual(['/v/0.wav']);
    expect(filter).toContain('[0:a]adelay=1500|1500[a0]');
    expect(filter).toMatch(/atrim=0:10\[out\]$/);
  });

  it('uses amix=inputs=2:normalize=0 for two beats', () => {
    const { filter } = narrationFilter(
      [
        { file: 'a.wav', outStartMs: 0 },
        { file: 'b.wav', outStartMs: 2500.4 },
      ],
      6000,
    );
    expect(filter).toContain('amix=inputs=2:normalize=0');
    expect(filter).toContain('[1:a]adelay=2500|2500[a1]');
  });

  it('zero placements gives an anullsrc of the given length', () => {
    const { inputs, filter } = narrationFilter([], 4500);
    expect(inputs).toEqual([]);
    expect(filter).toBe('anullsrc=r=24000:cl=mono:d=4.5');
  });
});

describe('buildNarrationTrack', () => {
  const timeMap: TimeMap = {
    segments: [
      { kind: 'gap', srcStart: 0, srcEnd: 1000, outStart: 0, outEnd: 1000, speed: 1, hold: 0 },
      { kind: 'beat', beatId: 7, srcStart: 1000, srcEnd: 3000, outStart: 1000, outEnd: 3000, speed: 1, hold: 0 },
    ],
    totalOutMs: 3000,
  };
  const manifest: VoiceManifest = { beats: [{ id: 7, file: '7.wav', durationMs: 1500 }] };
  const outPath = join(tmpdir(), 'dp-narration-test', 'n.wav');

  it('passes the built filter and the beat file to ffmpeg, placed at the beat outStart', async () => {
    const calls: string[][] = [];
    const run = async (_cmd: string, args: string[]) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    };
    await buildNarrationTrack({ manifest, timeMap, totalOutMs: 3000, voiceDir: '/voice', outPath }, run);
    const args = calls[0];
    expect(args).toEqual(expect.arrayContaining(['-i', '/voice/7.wav']));
    expect(args[args.indexOf('-filter_complex') + 1]).toContain('adelay=1000|1000');
    expect(args.at(-1)).toBe(outPath);
  });

  it('uses a silent lavfi source when there are no beats', async () => {
    const calls: string[][] = [];
    const run = async (_cmd: string, args: string[]) => {
      calls.push(args);
      return { stdout: '', stderr: '', code: 0 };
    };
    await buildNarrationTrack(
      { manifest: { beats: [] }, timeMap, totalOutMs: 3000, voiceDir: '/voice', outPath },
      run,
    );
    expect(calls[0]).toEqual(expect.arrayContaining(['-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=3']));
  });

  it('refuses a manifest beat that has no place in the time map', async () => {
    const run = async () => ({ stdout: '', stderr: '', code: 0 });
    const orphan: VoiceManifest = { beats: [{ id: 99, file: '99.wav', durationMs: 500 }] };
    await expect(
      buildNarrationTrack({ manifest: orphan, timeMap, totalOutMs: 3000, voiceDir: '/voice', outPath }, run),
    ).rejects.toThrow(/beat 99.*--from retime/s);
  });

  it('names ffmpeg and the fix when it is missing', async () => {
    const run = async () => ({ stdout: '', stderr: '', code: 127 });
    await expect(
      buildNarrationTrack({ manifest, timeMap, totalOutMs: 3000, voiceDir: '/voice', outPath }, run),
    ).rejects.toThrow(/ffmpeg.*brew install ffmpeg/s);
  });
});

describe('extractFrames', () => {
  it('uses fps and scale filters with a %06d pattern and returns the frame count', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dp-frames-'));
    const framesDir = join(dir, 'frames');
    let seen: string[] = [];
    const run = async (_cmd: string, args: string[]) => {
      seen = args;
      await mkdir(framesDir, { recursive: true });
      for (const n of ['000001.jpg', '000002.jpg', '000003.jpg']) await writeFile(join(framesDir, n), 'x');
      return { stdout: '', stderr: '', code: 0 };
    };
    const count = await extractFrames('/v.mp4', framesDir, { width: 1280, height: 720 }, 30, run);
    expect(count).toBe(3);
    expect(seen[seen.indexOf('-vf') + 1]).toBe('fps=30,scale=1280:720');
    expect(seen.at(-1)).toBe(join(framesDir, '%06d.jpg'));
  });
});
