import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFixture } from '../../scripts/make-fixture';
import { buildTimeMap, remapEvents } from '../../src/core/timemap';
import { planZoom } from '../../src/core/zoomplan';
import { runCommand } from '../../src/lib/exec';
import { probe } from '../../src/lib/ffmpeg';
import { projectPaths } from '../../src/project/paths';
import { readEvents, readJson, writeJson } from '../../src/project/store';
import { ProjectMetaSchema, type Beat, type VoiceManifest } from '../../src/project/types';
import { buildRender } from '../../scripts/build-render';
import { PKG_ROOT } from '../../src/config';
import { loadRenderDom, parseRenderProgress, renderScales, renderSource, runRender, sourceFrameSize } from '../../src/stages/render';
import type { ProjectMeta } from '../../src/project/types';

describe('parseRenderProgress', () => {
  it.each([
    ['PROGRESS 120 360', 120 / 360],
    ['PROGRESS 360 360', 1],
    ['PROGRESS 0 0', null],
    ['PROGRESS x y', null],
    ['something else', null],
  ])('%s -> %s', (line, expected) => {
    expect(parseRenderProgress(line)).toBe(expected);
  });
});

const metaOf = (over: Partial<ProjectMeta> = {}): ProjectMeta => ({
  version: 1,
  viewport: { width: 1280, height: 720, dpr: 2 },
  fps: 30,
  srcDurationMs: 1000,
  glossary: [],
  stages: {},
  ...over,
});

describe('renderSource and loadRenderDom', () => {
  const sessions = [{ id: 'a', url: 'http://x/', startMs: 0, endMs: 1000, replayable: true, reasons: [] }];
  async function withDom(files: boolean) {
    const root = await mkdtemp(join(tmpdir(), 'dp-renderdom-'));
    if (files) {
      const p = projectPaths(root);
      await mkdir(p.domDir, { recursive: true });
      await writeFile(p.domSessions, JSON.stringify({ sessions }));
    }
    return root;
  }

  it('source defaults to auto and follows the setting', () => {
    expect(renderSource(metaOf())).toBe('auto');
    expect(renderSource(metaOf({ settings: { source: 'pixel' } }))).toBe('pixel');
  });

  it('an old project (no domRecording) gets no dom, even if files exist', async () => {
    expect(await loadRenderDom(await withDom(true), metaOf())).toBeNull();
    expect(await loadRenderDom(await withDom(true), metaOf({ domRecording: false }))).toBeNull();
  });

  it('a domRecording project without sessions.json gets no dom', async () => {
    expect(await loadRenderDom(await withDom(false), metaOf({ domRecording: true }))).toBeNull();
  });

  it('a domRecording project gets its folder and sessions', async () => {
    const root = await withDom(true);
    expect(await loadRenderDom(root, metaOf({ domRecording: true }))).toEqual({ dir: projectPaths(root).domDir, sessions });
  });
});

describe('renderScales and sourceFrameSize', () => {
  it('standard quality outputs the viewport size, high outputs twice that', () => {
    expect(renderScales(metaOf()).outScale).toBe(1);
    expect(renderScales(metaOf({ settings: { quality: 'standard' } })).outScale).toBe(1);
    expect(renderScales(metaOf({ settings: { quality: 'high' } })).outScale).toBe(2);
  });

  it('srcScale is the recorded dpr', () => {
    expect(renderScales(metaOf()).srcScale).toBe(2);
    expect(renderScales(metaOf({ viewport: { width: 1280, height: 720, dpr: 1 } })).srcScale).toBe(1);
  });

  it('frames are extracted at the recorded pixel size: viewport times dpr', () => {
    expect(sourceFrameSize(metaOf())).toEqual({ width: 2560, height: 1440 });
  });

  it('an old project (dpr 1) extracts at the viewport size', () => {
    expect(sourceFrameSize(metaOf({ viewport: { width: 1920, height: 1080, dpr: 1 } }))).toEqual({ width: 1920, height: 1080 });
  });
});

describe.skipIf(!process.env.RUN_INTEGRATION)('runRender (integration)', () => {
  it('renders the fixture with tone narration into a valid mp4', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-render #1 '));
    await makeFixture(root);
    const p = projectPaths(root);
    const meta = await readJson(p.meta, ProjectMetaSchema);
    const events = await readEvents(p.events);

    await mkdir(p.voiceDir, { recursive: true });
    for (const id of [0, 1]) {
      const r = await runCommand('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5:sample_rate=24000',
        '-ac', '1', join(p.voiceDir, `${id}.wav`),
      ]);
      expect(r.code).toBe(0);
    }
    const manifest: VoiceManifest = {
      beats: [
        { id: 0, file: '0.wav', durationMs: 1500 },
        { id: 1, file: '1.wav', durationMs: 1500 },
      ],
    };
    const beats: Beat[] = [
      { id: 0, text: 'one', srcStart: 4000, srcEnd: 6000 },
      { id: 1, text: 'two', srcStart: 12_000, srcEnd: 13_500 },
    ];
    const timeMap = buildTimeMap({ beats, narrationMs: { 0: 1500, 1: 1500 }, events, srcDurationMs: meta.srcDurationMs });
    const zoomPlan = planZoom(remapEvents(events, timeMap), meta.viewport);
    await writeJson(p.voiceManifest, manifest);
    await writeJson(p.timeMap, timeMap);
    await writeJson(p.zoomPlan, zoomPlan);

    const progress: number[] = [];
    const lines: string[] = [];
    const out = await runRender(
      root,
      (f) => {
        if (f !== null) progress.push(f);
      },
      undefined,
      (l) => lines.push(l),
    );
    expect(lines).toEqual([]); // an old, pixel-only project makes no replay requests and logs nothing about them
    await expect(access(`${out.replace(/\.mp4$/, '')}.partial.mp4`)).rejects.toThrow(); // no temp file left behind
    expect(progress.length).toBeGreaterThan(0);
    progress.slice(1).forEach((f, i) => expect(f).toBeGreaterThanOrEqual(progress[i]));
    expect(progress.at(-1)).toBe(1);
    const info = await probe(out);
    expect(info).toMatchObject({ width: 1280, height: 720, videoCodec: 'h264', hasAudio: true });
    expect(Math.abs(info.durationMs - timeMap.totalOutMs)).toBeLessThanOrEqual(150);
    // the extracted frames (large at 2x) are removed once the clip exists
    await expect(access(p.framesDir)).rejects.toThrow();
  }, 600_000);

  it('high quality renders at twice the viewport size', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-render-high-'));
    await makeFixture(root);
    const p = projectPaths(root);
    const meta = await readJson(p.meta, ProjectMetaSchema);
    await writeJson(p.meta, { ...meta, settings: { quality: 'high' } });
    const events = await readEvents(p.events);
    await mkdir(p.voiceDir, { recursive: true });
    await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=24000', '-ac', '1', join(p.voiceDir, '0.wav')]);
    const beats: Beat[] = [{ id: 0, text: 'one', srcStart: 4000, srcEnd: 5000 }];
    const timeMap = buildTimeMap({ beats, narrationMs: { 0: 1000 }, events: events.filter((e) => e.t < 5000), srcDurationMs: 6000 });
    await writeJson(p.voiceManifest, { beats: [{ id: 0, file: '0.wav', durationMs: 1000 }] });
    await writeJson(p.timeMap, timeMap);
    await writeJson(p.zoomPlan, { keyframes: [], crossfades: [] });
    const out = await runRender(root);
    expect(await probe(out)).toMatchObject({ width: 2560, height: 1440 });
  }, 600_000);

  it('a failed render keeps the previous output and leaves no temp file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dp-render-fail-'));
    const out = join(dir, 'final.mp4');
    const audio = join(dir, 'a.wav');
    await writeFile(out, 'PREVIOUS GOOD VIDEO');
    expect((await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono:d=1', audio])).code).toBe(0);
    // frames that do not exist make the render page fail on the first frame
    const job = {
      viewport: { width: 320, height: 180 },
      fps: 30,
      totalOutMs: 1000,
      srcFrameCount: 30,
      timeMap: { segments: [{ kind: 'gap', srcStart: 0, srcEnd: 1000, outStart: 0, outEnd: 1000, speed: 1, hold: 0 }], totalOutMs: 1000 },
      zoomPlan: { keyframes: [], crossfades: [] },
      events: [],
      framesDir: join(dir, 'no-such-frames'),
    };
    await writeFile(join(dir, 'job.json'), JSON.stringify(job));
    const bundle = await buildRender(PKG_ROOT);
    const electron = createRequire(import.meta.url)('electron') as unknown as string;
    const code: number = await new Promise((res) => {
      const child = spawn(electron, [join(bundle, 'main.cjs'), '--job', join(dir, 'job.json'), '--out', out, '--audio', audio], {
        stdio: 'ignore',
      });
      child.on('close', (c) => res(c ?? 1));
    });
    expect(code).not.toBe(0);
    expect(await readFile(out, 'utf8')).toBe('PREVIOUS GOOD VIDEO');
    await expect(access(join(dir, 'final.partial.mp4'))).rejects.toThrow();
  }, 120_000);
});
