import { stat } from 'node:fs/promises';
import { projectPaths } from '../project/paths';
import { readJson } from '../project/store';
import { ProjectMetaSchema, ScriptSchema, TimeMapSchema, ZoomPlanSchema } from '../project/types';
import type { Preview } from '../app/api';

/** Everything the "Preview & export" timeline shows, all in the finished clip's time. */
export async function getPreview(root: string): Promise<Preview> {
  const p = projectPaths(root);
  let script, timeMap, zoomPlan;
  try {
    script = await readJson(p.script, ScriptSchema);
    timeMap = await readJson(p.timeMap, TimeMapSchema);
    zoomPlan = await readJson(p.zoomPlan, ZoomPlanSchema);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('Make the clip first.');
    throw e;
  }
  const meta = await readJson(p.meta, ProjectMetaSchema);

  const spans = new Map<number, { startMs: number; endMs: number }>();
  for (const s of timeMap.segments) {
    if (s.kind !== 'beat' || s.beatId === undefined) continue;
    const cur = spans.get(s.beatId);
    spans.set(s.beatId, { startMs: Math.min(cur?.startMs ?? Infinity, s.outStart), endMs: Math.max(cur?.endMs ?? 0, s.outEnd) });
  }
  const lines = script.beats
    .filter((b) => spans.has(b.id))
    .map((b) => ({ id: b.id, text: b.text, ...spans.get(b.id)! }))
    .sort((a, b) => a.startMs - b.startMs);

  // a zoom moment starts when the picture leaves 1x and ends when it returns; its strength is the deepest point
  const zooms: Preview['zooms'] = [];
  let open = false;
  for (const k of [...zoomPlan.keyframes].sort((a, b) => a.t - b.t)) {
    if (k.scale > 1) {
      if (!open) zooms.push({ t: k.t, scale: k.scale });
      else zooms[zooms.length - 1].scale = Math.max(zooms[zooms.length - 1].scale, k.scale);
      open = true;
    } else {
      open = false;
    }
  }

  const outScale = meta.settings?.quality === 'high' ? 2 : 1;
  const sizeBytes = await stat(p.final).then((s) => s.size, () => null);
  return {
    durationMs: timeMap.totalOutMs,
    lines,
    zooms,
    crossfades: zoomPlan.crossfades,
    zoomStrength: meta.settings?.zoomStrength ?? 'balanced',
    sizeBytes,
    resolution: { width: meta.viewport.width * outScale, height: meta.viewport.height * outScale },
    fps: meta.fps,
  };
}
