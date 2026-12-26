import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PipelineEvent } from '../../src/engine/events';
import { runCommand } from '../../src/lib/exec';
import { runPipeline, STAGES, type StageFns } from '../../src/pipeline';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta } from '../../src/project/types';

const meta: ProjectMeta = { version: 1, viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 5000, glossary: [], stages: {} };

async function rig(stage?: (name: string, signal: AbortSignal) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'dp-cancel-'));
  await writeJson(projectPaths(root).meta, meta);
  const calls: string[] = [];
  const fns = Object.fromEntries(
    STAGES.map((n) => [
      n,
      async (_r: string, ctx: { signal: AbortSignal }) => {
        calls.push(n);
        await stage?.(n, ctx.signal);
      },
    ]),
  ) as unknown as StageFns;
  const events: PipelineEvent[] = [];
  return { root, fns, calls, events, onEvent: (e: PipelineEvent) => events.push(e) };
}

describe('cancelling a run', () => {
  it('aborting before the run emits cancelled and runs no stage', async () => {
    const r = await rig();
    const ac = new AbortController();
    ac.abort();
    const res = await runPipeline(r.root, { signal: ac.signal }, r.fns, r.onEvent);
    expect(r.calls).toEqual([]);
    expect(res.cancelled).toBe(true);
    expect(r.events.map((e) => e.type)).toEqual(['cancelled']);
  });

  it('aborting during a stage stops before the next one and emits one cancelled', async () => {
    const ac = new AbortController();
    const r = await rig(async (name) => {
      if (name === 'transcribe') ac.abort();
    });
    const res = await runPipeline(r.root, { signal: ac.signal }, r.fns, r.onEvent);
    expect(r.calls).toEqual(['transcribe']);
    expect(res.cancelled).toBe(true);
    expect(r.events.filter((e) => e.type === 'cancelled')).toHaveLength(1);
    expect(r.events.some((e) => e.type === 'error')).toBe(false);
  });

  it('a stage that throws because it was aborted is cancelled, not an error', async () => {
    const ac = new AbortController();
    const r = await rig(async () => {
      ac.abort();
      throw new Error('killed');
    });
    const res = await runPipeline(r.root, { signal: ac.signal }, r.fns, r.onEvent);
    expect(res.cancelled).toBe(true);
    expect(r.events.map((e) => e.type)).not.toContain('error');
  });

  it('runCommand kills its child when the signal aborts', async () => {
    const ac = new AbortController();
    const t0 = Date.now();
    const p = runCommand('sleep', ['5'], { signal: ac.signal });
    setTimeout(() => ac.abort(), 100);
    const res = await p;
    expect(res.code).toBe(143);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('re-rendering keeps the old clip', () => {
  it('runPipeline with keepFinal does not delete final.mp4 when starting from zoom', async () => {
    const { mkdir, writeFile, access } = await import('node:fs/promises');
    const r = await rig();
    const p = projectPaths(r.root);
    await mkdir(p.outDir, { recursive: true });
    await writeFile(p.final, 'CLIP');
    await runPipeline(r.root, { from: 'zoom', keepFinal: true }, r.fns, r.onEvent);
    expect(await access(p.final).then(() => true, () => false)).toBe(true);
  });
});
