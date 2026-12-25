import { projectPaths } from './project/paths';
import { readJson, writeJson } from './project/store';
import { ProjectMetaSchema, ScriptSchema, STAGE_NAMES, TranscriptSchema, type StageName } from './project/types';
import { unsureGroups, DEFAULT_UNSURE_THRESHOLD } from './review/transcript';
import { approveScript } from './stages/rewrite';

export const STAGES: readonly StageName[] = STAGE_NAMES;
export type StageFns = Record<StageName, (root: string) => Promise<unknown>>;

export interface PipelineResult {
  stoppedForReview: boolean;
  /** Which review the run stopped for (set whenever `stoppedForReview` is true). */
  reviewKind?: 'transcript' | 'script';
  ran: StageName[];
  reviewPath?: string;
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
  opts: { from?: StageName; auto?: boolean; confidenceThreshold?: number },
  fns: StageFns,
): Promise<PipelineResult> {
  const p = projectPaths(root);
  const ran: StageName[] = [];
  const start = opts.from ? STAGES.indexOf(opts.from) : 0;
  for (const stage of STAGES.slice(start)) {
    try {
      await fns[stage](root);
    } catch (e) {
      throw new Error(`stage '${stage}' failed: ${e instanceof Error ? e.message : String(e)}`, { cause: e });
    }
    ran.push(stage);
    await recordStage(p.meta, stage);
    if (stage === 'transcribe') {
      // the transcript is always shown for review; `auto` skips it only when no word is in doubt
      const transcript = await readJson(p.transcript, TranscriptSchema);
      const unsure = unsureGroups(transcript, opts.confidenceThreshold ?? DEFAULT_UNSURE_THRESHOLD).length;
      if (!opts.auto || unsure > 0) return { stoppedForReview: true, reviewKind: 'transcript', ran, reviewPath: p.transcript };
    }
    if (stage === 'rewrite' && (await needsReview(root, !!opts.auto))) {
      return { stoppedForReview: true, reviewKind: 'script', ran, reviewPath: p.script };
    }
  }
  return { stoppedForReview: false, ran };
}
