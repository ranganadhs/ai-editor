import { rm } from 'node:fs/promises';
import { projectPaths } from '../project/paths';
import { readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, STAGE_NAMES, type StageName } from '../project/types';

/**
 * Forgets `stage` and every later stage: their records in project.json and the files they produced, so an edit
 * to something upstream can never be answered with stale output. The transcript itself is never deleted.
 * `keepFinal` leaves out/final.mp4 in place while a re-render runs (the render swaps it only when the new clip is complete).
 */
export async function invalidateFrom(root: string, stage: StageName, opts: { keepFinal?: boolean } = {}): Promise<void> {
  const p = projectPaths(root);
  const later = STAGE_NAMES.slice(STAGE_NAMES.indexOf(stage));
  const meta = await readJson(p.meta, ProjectMetaSchema);
  for (const s of later) delete meta.stages[s];
  await writeJson(p.meta, meta);

  const produced: Record<StageName, string[]> = {
    transcribe: [],
    rewrite: [p.script],
    voice: [p.voiceDir],
    retime: [p.timeMap],
    zoom: [p.zoomPlan],
    render: [p.final, p.framesDir, p.narration, p.renderJob],
  };
  for (const s of later) for (const path of produced[s]) if (!(opts.keepFinal && path === p.final)) await rm(path, { recursive: true, force: true });
}
