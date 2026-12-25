import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFixture } from '../scripts/make-fixture';
import { srcToOut } from '../src/core/timemap';
import { runCommand } from '../src/lib/exec';
import { probe } from '../src/lib/ffmpeg';
import { runPipeline, STAGES, type StageFns } from '../src/pipeline';
import { projectPaths } from '../src/project/paths';
import { readEvents, readJson, writeJson } from '../src/project/store';
import { ScriptSchema, TimeMapSchema, ZoomPlanSchema, type Script, type StageName } from '../src/project/types';
import { approveScript, runRewrite } from '../src/stages/rewrite';
import { runRender } from '../src/stages/render';
import { runRetime } from '../src/stages/retime';
import { runTranscribe } from '../src/stages/transcribe';
import { runVoice } from '../src/stages/voice';
import { runZoom } from '../src/stages/zoom';

const realFns: StageFns = {
  transcribe: (r) => runTranscribe(r),
  rewrite: (r) => runRewrite(r),
  voice: (r) => runVoice(r),
  retime: runRetime,
  zoom: runZoom,
  render: runRender,
};

describe.skipIf(!process.env.RUN_INTEGRATION)('end to end (ffmpeg + electron)', () => {
  it('a recording with no events still renders, with no zooms (Review Focus 1)', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-e2e-noevents-'));
    await makeFixture(root);
    const p = projectPaths(root);
    await writeFile(p.events, '');

    await mkdir(p.voiceDir, { recursive: true });
    for (const id of [0, 1]) {
      const r = await runCommand('ffmpeg', [
        '-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2:sample_rate=24000', '-ac', '1',
        join(p.voiceDir, `${id}.wav`),
      ]);
      expect(r.code).toBe(0);
    }
    const script: Script = {
      status: 'approved',
      beats: [
        { id: 0, text: 'First.', srcStart: 1000, srcEnd: 4000, source: 'llm', flags: [] },
        { id: 1, text: 'Second.', srcStart: 9000, srcEnd: 12_000, source: 'llm', flags: [] },
      ],
    };
    await writeJson(p.script, script);
    await writeJson(p.voiceManifest, {
      beats: [
        { id: 0, file: '0.wav', durationMs: 2000 },
        { id: 1, file: '1.wav', durationMs: 2000 },
      ],
    });
    const noop = async () => {};
    const fns: StageFns = { ...realFns, transcribe: noop, rewrite: noop, voice: noop };
    const result = await runPipeline(root, { from: 'voice' as StageName }, fns);
    expect(result.stoppedForReview).toBe(false);

    expect((await readJson(p.zoomPlan, ZoomPlanSchema)).keyframes).toEqual([]);
    const timeMap = await readJson(p.timeMap, TimeMapSchema);
    const info = await probe(p.final);
    expect(info).toMatchObject({ videoCodec: 'h264', hasAudio: true, width: 1280, height: 720 });
    expect(Math.abs(info.durationMs - timeMap.totalOutMs)).toBeLessThanOrEqual(150);
  }, 600_000);

  it.skipIf(!process.env.RUN_MODELS)('full pipeline on the fixture with real models, with sync check', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-e2e-full-'));
    await makeFixture(root);
    const p = projectPaths(root);

    let result = await runPipeline(root, { auto: true }, realFns);
    // a person would fix the transcript / script here; for the test, accept each draft and carry on
    for (let guard = 0; result.stoppedForReview && guard < 4; guard++) {
      if (result.reviewKind === 'transcript') {
        result = await runPipeline(root, { from: 'rewrite', auto: true }, realFns);
      } else {
        await approveScript(root);
        result = await runPipeline(root, { from: 'voice' }, realFns);
      }
    }
    expect(result.stoppedForReview).toBe(false);

    const info = await probe(p.final);
    expect(info).toMatchObject({ videoCodec: 'h264', hasAudio: true });

    // sync: every click inside a beat's source span zooms in within that beat's output window (+-150 ms)
    const script = await readJson(p.script, ScriptSchema);
    const timeMap = await readJson(p.timeMap, TimeMapSchema);
    const plan = await readJson(p.zoomPlan, ZoomPlanSchema);
    const events = await readEvents(p.events);
    for (const click of events.filter((e) => e.type === 'click')) {
      const beat = script.beats.find((b) => click.t >= b.srcStart && click.t <= b.srcEnd);
      if (!beat) continue;
      const seg = timeMap.segments.find((s) => s.kind === 'beat' && s.beatId === beat.id)!;
      const out = srcToOut(timeMap, click.t);
      expect(plan.keyframes.some((k) => Math.abs(k.t - out) <= 1 && k.scale > 1)).toBe(true);
      expect(out).toBeGreaterThanOrEqual(seg.outStart - 150);
      expect(out).toBeLessThanOrEqual(seg.outEnd + 150);
    }
  }, 1_800_000);
});
