import type { PipelineEvent, StageFn } from './engine/events';
import { projectPaths } from './project/paths';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { invalidateFrom } from './review/invalidate';
import { readJson, writeJson } from './project/store';
import { ProjectMetaSchema, ScriptSchema, STAGE_NAMES, TranscriptSchema, type StageName } from './project/types';
import { unsureGroups, DEFAULT_UNSURE_THRESHOLD } from './review/transcript';
import { approveScript } from './stages/rewrite';

export const STAGES: readonly StageName[] = STAGE_NAMES;
export type StageFns = Record<StageName, StageFn>;

export interface PipelineResult {
  stoppedForReview: boolean;
  /** Which review the run stopped for (set whenever `stoppedForReview` is true). */
  reviewKind?: 'transcript' | 'script';
  ran: StageName[];
  reviewPath?: string;
  /** The run was cancelled by the user (a `cancelled` event was emitted). */
  cancelled?: boolean;
}

async function recordStage(metaPath: string, stage: StageName): Promise<void> {
  const meta = await readJson(metaPath, ProjectMetaSchema);
  meta.stages[stage] = { doneAt: new Date().toISOString() };
  await writeJson(metaPath, meta);
}

/** In auto mode a clean script is approved; any flagged or fallback beat still needs a human look. */
async function needsReview(root: string, auto: boolean): Promise<boolean> {
  if (!auto) return true;
  const p = projectPaths(root);
  const script = await readJson(p.script, ScriptSchema);
  if (script.beats.some((b) => b.flags.length > 0 || b.source === 'fallback')) return true;
  if ((script.warnings ?? []).length > 0) return true;
  if (script.beats.length === 0) {
    // an empty script is only fine when nothing was said
    const transcript = await readJson(p.transcript, TranscriptSchema).catch(() => ({ words: [] }));
    if (transcript.words.length > 0) return true;
  }
  await approveScript(root);
  return false;
}

export async function runPipeline(
  root: string,
  opts: { from?: StageName; auto?: boolean; confidenceThreshold?: number; signal?: AbortSignal; keepFinal?: boolean },
  fns: StageFns,
  onEvent?: (e: PipelineEvent) => void,
): Promise<PipelineResult> {
  const p = projectPaths(root);
  const ran: StageName[] = [];
  const signal = opts.signal ?? new AbortController().signal;
  // a faulty listener must never stop the pipeline
  const emit = (e: PipelineEvent) => {
    try {
      // an async listener that rejects must not become an unhandled rejection
      void Promise.resolve(onEvent?.(e)).catch(() => {});
    } catch {
      /* ignored */
    }
  };
  const stop = (r: PipelineResult & { reviewKind: 'transcript' | 'script'; reviewPath: string }) => {
    emit({ type: 'stopped-for-review', kind: r.reviewKind, path: r.reviewPath });
    return r;
  };
  const cancelled = (): PipelineResult => {
    emit({ type: 'cancelled' });
    return { stoppedForReview: false, ran, cancelled: true };
  };
  if (signal.aborted) return cancelled();
  let start = opts.from ? STAGES.indexOf(opts.from) : 0;
  if (!opts.from) {
    // a plain re-run must never throw away words the user already corrected; --from transcribe is the explicit way
    const existing = await readJson(p.transcript, TranscriptSchema).catch(() => null);
    if (existing?.words.some((w) => w.edited)) start = STAGES.indexOf('rewrite');
  }
  if (opts.confidenceThreshold !== undefined) {
    const m = await readJson(p.meta, ProjectMetaSchema);
    m.settings = { ...(m.settings ?? {}), confidenceThreshold: opts.confidenceThreshold };
    await writeJson(p.meta, m);
  }
  // whatever the first stage produces replaces everything after it: stale output is never shown or reused
  await invalidateFrom(root, STAGES[start], { keepFinal: opts.keepFinal });
  if (STAGES[start] === 'transcribe') await rm(join(dirname(p.transcript), 'transcript.original.json'), { force: true });
  for (const stage of STAGES.slice(start)) {
    if (signal.aborted) return cancelled();
    emit({ type: 'stage-start', stage });
    const t0 = Date.now();
    try {
      await fns[stage](root, { report: (fraction, detail) => emit({ type: 'stage-progress', stage, fraction, detail }), signal });
    } catch (e) {
      if (signal.aborted) return cancelled(); // a stage that died because we killed it is a cancel, not a failure
      const message = e instanceof Error ? e.message : String(e);
      emit({ type: 'error', stage, message });
      throw new Error(`stage '${stage}' failed: ${message}`, { cause: e });
    }
    try {
      ran.push(stage);
      await recordStage(p.meta, stage);
      if (signal.aborted) return cancelled();
      emit({ type: 'stage-done', stage, ms: Date.now() - t0 });
      if (stage === 'transcribe') {
        // the transcript is always shown for review; `auto` skips it only when no word is in doubt
        const transcript = await readJson(p.transcript, TranscriptSchema);
        const unsure = unsureGroups(transcript, opts.confidenceThreshold ?? DEFAULT_UNSURE_THRESHOLD).length;
        if (!opts.auto || unsure > 0) {
          return stop({ stoppedForReview: true, reviewKind: 'transcript', ran, reviewPath: p.transcript });
        }
      }
      if (stage === 'rewrite' && (await needsReview(root, !!opts.auto))) {
        return stop({ stoppedForReview: true, reviewKind: 'script', ran, reviewPath: p.script });
      }
    } catch (e) {
      emit({ type: 'error', stage, message: e instanceof Error ? e.message : String(e) });
      throw e;
    }
  }
  emit({ type: 'done', ran });
  return { stoppedForReview: false, ran };
}
