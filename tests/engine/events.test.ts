import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PipelineEvent } from '../../src/engine/events';
import { runPipeline, STAGES, type StageFns } from '../../src/pipeline';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta, Script, Transcript } from '../../src/project/types';

const meta: ProjectMeta = {
  version: 1,
  viewport: { width: 1280, height: 720, dpr: 1 },
  fps: 30,
  srcDurationMs: 5000,
  glossary: [],
  stages: {},
};
const transcript: Transcript = { words: [{ text: 'hello', start: 0, end: 300, confidence: 0.95 }] };
const script: Script = { status: 'draft', beats: [{ id: 0, text: 'Hello.', srcStart: 0, srcEnd: 300, source: 'llm', flags: [] }] };

async function rig(overrides: Partial<Record<(typeof STAGES)[number], StageFns[keyof StageFns]>> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dp-events-'));
  const p = projectPaths(root);
  await writeJson(p.meta, meta);
  const fns = Object.fromEntries(
    STAGES.map((name) => [
      name,
      overrides[name] ??
        (async () => {
          if (name === 'transcribe') await writeJson(p.transcript, transcript);
          if (name === 'rewrite') await writeJson(p.script, script);
        }),
    ]),
  ) as unknown as StageFns;
  const events: PipelineEvent[] = [];
  return { root, fns, events, onEvent: (e: PipelineEvent) => events.push(e) };
}

describe('pipeline events', () => {
  it('emits start, progress, done per stage in order, then done', async () => {
    const r = await rig({
      voice: async (_root, ctx) => {
        ctx.report(0.5, 'line 1 of 2');
        ctx.report(1);
      },
    });
    await runPipeline(r.root, { auto: true }, r.fns, r.onEvent);
    const voice = r.events.filter((e) => 'stage' in e && e.stage === 'voice');
    expect(voice.map((e) => e.type)).toEqual(['stage-start', 'stage-progress', 'stage-progress', 'stage-done']);
    expect(voice[1]).toMatchObject({ fraction: 0.5, detail: 'line 1 of 2' });
    expect(voice[3]).toMatchObject({ type: 'stage-done' });
    const done = voice[3] as { ms: number };
    expect(done.ms).toBeGreaterThanOrEqual(0);
    expect(r.events.filter((e) => e.type === 'stage-start').map((e) => (e as { stage: string }).stage)).toEqual([...STAGES]);
    expect(r.events.at(-1)).toEqual({ type: 'done', ran: [...STAGES] });
  });

  it('a stop for review emits stopped-for-review and no done event', async () => {
    const r = await rig();
    await runPipeline(r.root, {}, r.fns, r.onEvent);
    expect(r.events.at(-1)).toMatchObject({ type: 'stopped-for-review', kind: 'transcript' });
    expect(r.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('a throwing stage gives exactly one error event and the original error still reaches the caller (Review Focus 5)', async () => {
    const r = await rig({
      zoom: async () => {
        throw new Error('boom');
      },
    });
    await expect(runPipeline(r.root, { auto: true }, r.fns, r.onEvent)).rejects.toThrow(/stage 'zoom' failed.*boom/s);
    const errors = r.events.filter((e) => e.type === 'error');
    expect(errors).toEqual([{ type: 'error', stage: 'zoom', message: 'boom' }]);
    expect(r.events.some((e) => e.type === 'done')).toBe(false);
  });

  it('a listener that throws never stops the run', async () => {
    const r = await rig();
    const result = await runPipeline(r.root, { auto: true }, r.fns, () => {
      throw new Error('bad listener');
    });
    expect(result.stoppedForReview).toBe(false);
    expect(result.ran).toEqual([...STAGES]);
  });

  it('works with no listener at all', async () => {
    const r = await rig();
    expect((await runPipeline(r.root, { auto: true }, r.fns)).ran).toEqual([...STAGES]);
  });
});
