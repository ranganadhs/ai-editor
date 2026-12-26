import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobEvent } from '../../src/app/api';
import { JobRunner } from '../../src/app/service/jobs';
import { STAGES, type StageFns } from '../../src/pipeline';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta } from '../../src/project/types';

const meta: ProjectMeta = { version: 1, viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 5000, glossary: [], stages: {} };
const transcript = { words: [{ text: 'hello', start: 0, end: 300, confidence: 0.95 }] };

async function rig(over: Partial<Record<string, (ctx: { report: (f: number | null, d?: string) => void; signal: AbortSignal }) => Promise<void>>> = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dp-jobs-'));
  const p = projectPaths(root);
  await writeJson(p.meta, meta);
  const fns = Object.fromEntries(
    STAGES.map((n) => [
      n,
      async (_r: string, ctx: never) => {
        if (n === 'transcribe') await writeJson(p.transcript, transcript);
        await over[n]?.(ctx);
      },
    ]),
  ) as unknown as StageFns;
  const events: JobEvent[] = [];
  const runner = new JobRunner({ fns, onEvent: (e) => events.push(e) });
  return { root, runner, events };
}

describe('JobRunner', () => {
  it('tags events with root and jobKind', async () => {
    const { root, runner, events } = await rig();
    await runner.run(root, 'process', { auto: false });
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.root === root && e.jobKind === 'process')).toBe(true);
  });

  it('current() reports the stage and fraction while running, and is null afterwards', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let seen: unknown = null;
    const { root, runner } = await rig({
      transcribe: async (ctx) => {
        ctx.report(0.4, 'listening');
        seen = runner.current();
        await gate;
      },
    });
    const run = runner.run(root, 'process', {});
    await new Promise((r) => setTimeout(r, 20));
    release();
    await run;
    expect(seen).toMatchObject({ root, kind: 'process', stage: 'transcribe', fraction: 0.4, detail: 'listening', state: 'running' });
    expect(runner.current()).toBeNull();
  });

  it('refuses a second job while one runs, and recovers after a failure', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const a = await rig({ transcribe: async () => void (await gate) });
    const first = a.runner.run(a.root, 'process', {});
    await new Promise((r) => setTimeout(r, 10));
    await expect(a.runner.run(a.root, 'process', {})).rejects.toThrow('another job is running');
    release();
    await first;

    const b = await rig({ transcribe: async () => { throw new Error('boom'); } });
    await expect(b.runner.run(b.root, 'process', {})).rejects.toThrow('boom');
    expect(b.runner.current()).toBeNull();
    expect(b.events.filter((e) => e.type === 'error')).toHaveLength(1);
    await expect(b.runner.run(b.root, 'process', { from: 'rewrite' })).resolves.toBeDefined();
  });

  it('cancel of a root that is not running returns false; cancel of the running one stops it', async () => {
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const { root, runner, events } = await rig({
      transcribe: async (ctx) => {
        started();
        await new Promise<void>((res) => ctx.signal.addEventListener('abort', () => res()));
      },
    });
    expect(runner.cancel(root)).toBe(false);
    const run = runner.run(root, 'process', {});
    await running;
    expect(runner.cancel(root)).toBe(true);
    expect(runner.current()?.state).toBe('cancelling');
    const res = await run;
    expect(res.cancelled).toBe(true);
    expect(events.at(-1)?.type).toBe('cancelled');
  });
});
