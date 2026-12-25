import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp } from 'node:fs/promises';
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
import { runRender } from '../../src/stages/render';

describe.skipIf(!process.env.RUN_INTEGRATION)('runRender (integration)', () => {
  it('renders the fixture with tone narration into a valid mp4', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-render-'));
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

    const out = await runRender(root);
    const info = await probe(out);
    expect(info).toMatchObject({ width: 1280, height: 720, videoCodec: 'h264', hasAudio: true });
    expect(Math.abs(info.durationMs - timeMap.totalOutMs)).toBeLessThanOrEqual(150);
  }, 600_000);
});
