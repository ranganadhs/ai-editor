import { remapEvents } from '../core/timemap';
import { planZoom, ZOOM_PRESETS } from '../core/zoomplan';
import { projectPaths } from '../project/paths';
import { readEvents, readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, TimeMapSchema, type ZoomPlan } from '../project/types';

export async function runZoom(root: string): Promise<ZoomPlan> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const timeMap = await readJson(p.timeMap, TimeMapSchema);
  const events = remapEvents(await readEvents(p.events), timeMap);
  const plan = planZoom(events, meta.viewport, ZOOM_PRESETS[meta.settings?.zoomStrength ?? 'balanced'], meta.fps);
  await writeJson(p.zoomPlan, plan);
  return plan;
}
