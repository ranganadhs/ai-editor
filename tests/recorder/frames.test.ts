import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecordingClock } from '../../src/recorder/clock';
import { assembleVideo, buildConcatList, FrameRecorder, type FrameRef } from '../../src/recorder/frames';
import { runCommand } from '../../src/lib/exec';
import { probe } from '../../src/lib/ffmpeg';

const f = (t: number, n: number): FrameRef => ({ t, file: `frames/${String(n).padStart(6, '0')}.jpg` });
const durations = (list: string) => [...list.matchAll(/^duration ([\d.]+)$/gm)].map((m) => Number(m[1]));
const files = (list: string) => [...list.matchAll(/^file '(.+)'$/gm)].map((m) => m[1]);

describe('buildConcatList', () => {
  it('gives the first frame t=0 even if it arrived late', () => {
    const list = buildConcatList([f(250, 1), f(1000, 2)], 2000, 30);
    expect(durations(list)).toEqual([1, 1]);
  });

  it('durations run to the next frame and the last frame runs to endMs', () => {
    const list = buildConcatList([f(0, 1), f(400, 2), f(1000, 3)], 5000, 30);
    expect(durations(list)).toEqual([0.4, 0.6, 4]);
    expect(files(list)).toEqual(['frames/000001.jpg', 'frames/000002.jpg', 'frames/000003.jpg', 'frames/000003.jpg']);
  });

  it('a static page (one frame, endMs 30000) produces one 30-second entry', () => {
    expect(durations(buildConcatList([f(0, 1)], 30_000, 30))).toEqual([30]);
  });

  it('frames at the same instant keep only the later one', () => {
    const list = buildConcatList([f(0, 1), f(500, 2), f(500, 3)], 1000, 30);
    expect(files(list).slice(0, 2)).toEqual(['frames/000001.jpg', 'frames/000003.jpg']);
    expect(durations(list)).toEqual([0.5, 0.5]);
  });

  it('gives the last frame one frame of time when endMs is not after it', () => {
    expect(durations(buildConcatList([f(0, 1), f(900, 2)], 900, 30)).at(-1)).toBeCloseTo(1 / 30, 5);
  });

  it('throws a clear error when no frames were captured', () => {
    expect(() => buildConcatList([], 1000, 30)).toThrow(/no frames/i);
  });
});

describe('FrameRecorder', () => {
  it('writes numbered jpgs and an incremental frames.jsonl', async () => {
    const raw = await mkdtemp(join(tmpdir(), 'dp-frames-'));
    const clock = new RecordingClock();
    clock.start(5_000);
    const fr = new FrameRecorder(raw, clock);
    await fr.add(5_000, Buffer.from('a'));
    await fr.add(5_400, Buffer.from('bb'));
    expect(fr.frames).toEqual([f(0, 1), f(400, 2)]);
    expect(fr.lastT).toBe(400);
    expect((await readdir(join(raw, 'frames'))).sort()).toEqual(['000001.jpg', '000002.jpg']);
    const lines = (await readFile(join(raw, 'frames.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    expect(lines).toEqual([f(0, 1), f(400, 2)]);
  });
});

describe.skipIf(!process.env.RUN_INTEGRATION)('assembleVideo (integration)', () => {
  const pixel = (video: string, atSec: number): number[] => {
    const buf = execFileSync('ffmpeg', ['-v', 'error', '-ss', String(atSec), '-i', video, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], {
      maxBuffer: 50_000_000,
    });
    return [buf[0], buf[1], buf[2]];
  };

  it('turns three jpegs at 0, 1000 and 1500 ms (endMs 3000) into a 3.0 s h264 video with the right colors at the right times', async () => {
    const raw = await mkdtemp(join(tmpdir(), 'dp-assemble-'));
    const clock = new RecordingClock();
    clock.start(10_000);
    const fr = new FrameRecorder(raw, clock);
    const shots: [string, number][] = [['red', 10_000], ['green', 11_000], ['blue', 11_500]];
    for (const [color, epoch] of shots) {
      const tmp = join(raw, `${color}.jpg`);
      expect((await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', `color=c=${color}:s=640x360`, '-frames:v', '1', tmp])).code).toBe(0);
      await fr.add(epoch, await readFile(tmp));
    }
    await assembleVideo(raw, fr.frames, 3000, { width: 640, height: 360 }, 30);
    const info = await probe(join(raw, 'video.mp4'));
    expect(info).toMatchObject({ width: 640, height: 360, videoCodec: 'h264' });
    expect(Math.abs(info.durationMs - 3000)).toBeLessThanOrEqual(100);
    const dominant = (rgb: number[]) => rgb.indexOf(Math.max(...rgb));
    expect(dominant(pixel(join(raw, 'video.mp4'), 0.5))).toBe(0); // red
    expect(dominant(pixel(join(raw, 'video.mp4'), 1.2))).toBe(1); // green
    expect(dominant(pixel(join(raw, 'video.mp4'), 2.5))).toBe(2); // blue
  }, 60_000);
});
