import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runPipeline, STAGES, type StageFns } from '../src/pipeline';
import { runRetime } from '../src/stages/retime';
import { runZoom } from '../src/stages/zoom';
import { projectPaths } from '../src/project/paths';
import { readJson, writeJson } from '../src/project/store';
import {
  ProjectMetaSchema,
  ScriptSchema,
  TimeMapSchema,
  ZoomPlanSchema,
  type ProjectMeta,
  type Script,
  type Transcript,
} from '../src/project/types';

const meta: ProjectMeta = {
  version: 1,
  viewport: { width: 1280, height: 720, dpr: 1 },
  fps: 30,
  srcDurationMs: 12_000,
  glossary: [],
  stages: {},
};

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'dp-pipe-'));
  const p = projectPaths(root);
  await writeJson(p.meta, meta);
  return { root, p };
}

const confident: Transcript = { words: [{ text: 'hello', start: 0, end: 300, confidence: 0.95 }] };

function fakes(p: ReturnType<typeof projectPaths>, script: Script, failAt?: string, transcript: Transcript = confident) {
  const calls: string[] = [];
  const fns = Object.fromEntries(
    STAGES.map((name) => [
      name,
      async () => {
        calls.push(name);
        if (name === failAt) throw new Error('boom');
        if (name === 'transcribe') await writeJson(p.transcript, transcript);
        if (name === 'rewrite') await writeJson(p.script, script);
      },
    ]),
  ) as unknown as StageFns;
  return { fns, calls };
}

const cleanScript: Script = {
  status: 'draft',
  beats: [{ id: 0, text: 'Hello.', srcStart: 0, srcEnd: 1000, source: 'llm', flags: [] }],
};

describe('runPipeline', () => {
  it('runs all stages in order with auto and approves a clean script', async () => {
    const { root, p } = await project();
    const { fns, calls } = fakes(p, cleanScript);
    const r = await runPipeline(root, { auto: true }, fns);
    expect(calls).toEqual([...STAGES]);
    expect(r).toMatchObject({ stoppedForReview: false, ran: [...STAGES] });
    expect((await readJson(p.script, ScriptSchema)).status).toBe('approved');
  });

  it('starting from rewrite without auto stops after rewrite with reviewKind script', async () => {
    const { root, p } = await project();
    const { fns, calls } = fakes(p, cleanScript);
    const r = await runPipeline(root, { from: 'rewrite' }, fns);
    expect(calls).toEqual(['rewrite']);
    expect(r).toMatchObject({ stoppedForReview: true, reviewKind: 'script', ran: ['rewrite'], reviewPath: p.script });
    expect((await readJson(p.script, ScriptSchema)).status).toBe('draft');
  });

  it('the default run stops after transcribe for transcript review, even with no unsure word (Review Focus 1)', async () => {
    const { root, p } = await project();
    const { fns, calls } = fakes(p, cleanScript);
    const r = await runPipeline(root, {}, fns);
    expect(calls).toEqual(['transcribe']);
    expect(r).toMatchObject({ stoppedForReview: true, reviewKind: 'transcript', ran: ['transcribe'], reviewPath: p.transcript });
  });

  it('auto continues past the transcript when no word is unsure', async () => {
    const { root, p } = await project();
    const { fns, calls } = fakes(p, cleanScript);
    const r = await runPipeline(root, { auto: true }, fns);
    expect(calls).toEqual([...STAGES]);
    expect(r.stoppedForReview).toBe(false);
  });

  it('auto stops after transcribe when a word is under the threshold', async () => {
    const { root, p } = await project();
    const shaky: Transcript = { words: [{ text: 'costumer', start: 0, end: 400, confidence: 0.3 }] };
    const { fns, calls } = fakes(p, cleanScript, undefined, shaky);
    const r = await runPipeline(root, { auto: true }, fns);
    expect(calls).toEqual(['transcribe']);
    expect(r).toMatchObject({ stoppedForReview: true, reviewKind: 'transcript' });
  });

  it('filler words under the threshold do not count as unsure', async () => {
    const { root, p } = await project();
    const fillers: Transcript = { words: [{ text: 'um,', start: 0, end: 300, confidence: 0.2 }, { text: 'hello', start: 320, end: 600, confidence: 0.9 }] };
    const { fns } = fakes(p, cleanScript, undefined, fillers);
    expect((await runPipeline(root, { auto: true }, fns)).stoppedForReview).toBe(false);
  });

  it('the confidenceThreshold option is honored', async () => {
    const { root, p } = await project();
    const mid: Transcript = { words: [{ text: 'almost', start: 0, end: 400, confidence: 0.5 }] };
    const a = fakes(p, cleanScript, undefined, mid);
    expect((await runPipeline(root, { auto: true }, a.fns)).reviewKind).toBe('transcript'); // 0.5 < default 0.55
    const b = fakes(p, cleanScript, undefined, mid);
    expect((await runPipeline(root, { auto: true, confidenceThreshold: 0.4 }, b.fns)).stoppedForReview).toBe(false);
  });

  it('starting from rewrite never stops for the transcript', async () => {
    const { root, p } = await project();
    const shaky: Transcript = { words: [{ text: 'costumer', start: 0, end: 400, confidence: 0.3 }] };
    await writeJson(p.transcript, shaky);
    const { fns, calls } = fakes(p, cleanScript, undefined, shaky);
    const r = await runPipeline(root, { from: 'rewrite', auto: true }, fns);
    expect(calls[0]).toBe('rewrite');
    expect(r.reviewKind).toBeUndefined(); // the transcript gate belongs to the run that executes `transcribe`
    expect(r.stoppedForReview).toBe(false); // a clean script with auto is approved and the run finishes
  });

  it('--from voice skips earlier stages', async () => {
    const { root, p } = await project();
    const { fns, calls } = fakes(p, cleanScript);
    const r = await runPipeline(root, { from: 'voice' }, fns);
    expect(calls).toEqual(['voice', 'retime', 'zoom', 'render']);
    expect(r.stoppedForReview).toBe(false);
  });

  it('auto still stops when the script has a flagged beat', async () => {
    const { root, p } = await project();
    const flagged: Script = {
      status: 'draft',
      beats: [{ ...cleanScript.beats[0], flags: ['unsupported: Payroll'] }],
    };
    const { fns, calls } = fakes(p, flagged);
    const r = await runPipeline(root, { auto: true }, fns);
    expect(r.stoppedForReview).toBe(true);
    expect(r.reviewKind).toBe('script');
    expect(calls).toEqual(['transcribe', 'rewrite']);
  });

  it('auto still stops when the script carries warnings (dropped content, lost negation)', async () => {
    const { root, p } = await project();
    const warned: Script = { ...cleanScript, warnings: ['dropped utterance 1: "delete the old invoice"'] };
    const { fns } = fakes(p, warned);
    expect((await runPipeline(root, { auto: true }, fns)).stoppedForReview).toBe(true);
  });

  it('auto still stops when the script has no beats but the transcript had words', async () => {
    const { root, p } = await project();
    await writeJson(p.transcript, { words: [{ text: 'hello', start: 0, end: 300 }] });
    const { fns } = fakes(p, { status: 'draft', beats: [] });
    expect((await runPipeline(root, { auto: true }, fns)).stoppedForReview).toBe(true);
  });

  it('auto still stops when a beat came from the fallback', async () => {
    const { root, p } = await project();
    const fallback: Script = { status: 'draft', beats: [{ ...cleanScript.beats[0], source: 'fallback' }] };
    const { fns } = fakes(p, fallback);
    expect((await runPipeline(root, { auto: true }, fns)).stoppedForReview).toBe(true);
  });

  it('a throwing stage stops the run and the error names the stage', async () => {
    const { root, p } = await project();
    const { fns, calls } = fakes(p, cleanScript, 'voice');
    await expect(runPipeline(root, { auto: true }, fns)).rejects.toThrow(/stage 'voice' failed.*boom/s);
    expect(calls).toEqual(['transcribe', 'rewrite', 'voice']);
  });

  it('records each successful stage in project.json', async () => {
    const { root, p } = await project();
    const { fns } = fakes(p, cleanScript, 'zoom');
    await runPipeline(root, { auto: true }, fns).catch(() => {});
    const m = await readJson(p.meta, ProjectMetaSchema);
    expect(Object.keys(m.stages).sort()).toEqual(['retime', 'rewrite', 'transcribe', 'voice']);
    expect(typeof m.stages.voice?.doneAt).toBe('string');
  });
});

describe('runRetime / runZoom', () => {
  it('builds a time map from the script and voice, then a zoom plan from the remapped events', async () => {
    const { root, p } = await project();
    await mkdir(join(root, 'raw'), { recursive: true });
    const script: Script = {
      status: 'approved',
      beats: [{ id: 0, text: 'Click the button.', srcStart: 2000, srcEnd: 4000, source: 'llm', flags: [] }],
    };
    await writeJson(p.script, script);
    await writeJson(p.voiceManifest, { beats: [{ id: 0, file: '0.wav', durationMs: 2000 }] });
    await writeFile(
      p.events,
      JSON.stringify({
        t: 3000,
        type: 'click',
        x: 600,
        y: 300,
        box: { x: 500, y: 280, w: 200, h: 40 },
        selector: null,
        text: 'Go',
      }) + '\n',
    );

    const timeMap = await runRetime(root);
    expect((await readJson(p.timeMap, TimeMapSchema)).totalOutMs).toBe(timeMap.totalOutMs);
    const beatSeg = timeMap.segments.find((s) => s.kind === 'beat')!;
    expect(beatSeg.outEnd - beatSeg.outStart).toBeCloseTo(2000, 6);

    const plan = await runZoom(root);
    expect((await readJson(p.zoomPlan, ZoomPlanSchema)).keyframes).toEqual(plan.keyframes);
    // the click lands 1 s into the beat: the camera is already in by then, and the shot is anchored there
    expect(plan.shots![0].t0).toBeCloseTo(beatSeg.outStart + 1000, 6);
    expect(plan.keyframes.find((k) => k.scale > 1.3)!.t).toBeLessThanOrEqual(beatSeg.outStart + 1000);
  });

  it('with no events at all the zoom plan is empty', async () => {
    const { root, p } = await project();
    await mkdir(join(root, 'raw'), { recursive: true });
    await writeJson(p.script, { status: 'approved', beats: [] });
    await writeJson(p.voiceManifest, { beats: [] });
    await writeFile(p.events, '');
    await runRetime(root);
    expect((await runZoom(root)).keyframes).toEqual([]);
  });

  describe('stale state', () => {
    it('re-running from rewrite after a finished project removes the old final video and voice', async () => {
      const { root, p } = await project();
      await mkdir(p.voiceDir, { recursive: true });
      await writeFile(join(p.voiceDir, '0.wav'), 'x');
      await mkdir(join(p.final, '..'), { recursive: true });
      await writeFile(p.final, 'x');
      await writeJson(p.transcript, confident);
      const { fns } = fakes(p, cleanScript);
      await runPipeline(root, { from: 'rewrite' }, fns);
      const { access } = await import('node:fs/promises');
      const gone = (f: string) => access(f).then(() => false, () => true);
      expect(await gone(p.final)).toBe(true);
      expect(await gone(p.voiceDir)).toBe(true);
    });

    it('a plain re-run does not re-transcribe over a hand-corrected transcript', async () => {
      const { root, p } = await project();
      await writeJson(p.transcript, { words: [{ text: 'customer', start: 0, end: 300, confidence: 0.3, edited: true }] });
      const { fns, calls } = fakes(p, cleanScript);
      await runPipeline(root, { auto: true }, fns);
      expect(calls).not.toContain('transcribe');
      expect(calls[0]).toBe('rewrite');
    });

    it('an explicit --from transcribe does re-transcribe', async () => {
      const { root, p } = await project();
      await writeJson(p.transcript, { words: [{ text: 'customer', start: 0, end: 300, confidence: 0.3, edited: true }] });
      const { fns, calls } = fakes(p, cleanScript);
      await runPipeline(root, { from: 'transcribe', auto: true }, fns);
      expect(calls[0]).toBe('transcribe');
    });

    it('remembers the confidence threshold so the review shows what the run stopped for', async () => {
      const { root, p } = await project();
      const t: Transcript = { words: [{ text: 'hello', start: 0, end: 300, confidence: 0.6 }] };
      const { fns } = fakes(p, cleanScript, undefined, t);
      const r = await runPipeline(root, { auto: true, confidenceThreshold: 0.7 }, fns);
      expect(r.reviewKind).toBe('transcript');
      const { getTranscriptReview } = await import('../src/review/readModels');
      const review = await getTranscriptReview(root);
      expect(review.threshold).toBe(0.7);
      expect(review.unsureCount).toBe(1);
    });

    it('emits an error event when work after a stage fails, and tolerates an async listener that rejects', async () => {
      const { root, p } = await project();
      const { fns } = fakes(p, cleanScript);
      const events: string[] = [];
      const bad = async () => {
        throw new Error('listener');
      };
      await runPipeline(root, { auto: true }, fns, bad as never);
      // post-stage failure: break project.json after transcribe
      const broken = { ...fns, transcribe: async () => { await writeJson(p.transcript, confident); await writeFile(p.meta, '{not json'); } } as StageFns;
      await expect(runPipeline(root, { auto: true }, broken, (e) => events.push(e.type))).rejects.toThrow();
      expect(events.filter((e) => e === 'error')).toHaveLength(1);
    });
  });
});
