import { projectPaths } from '../project/paths';
import { readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, ProjectSettingsSchema, type ProjectMeta, type ProjectSettings } from '../project/types';
import { invalidateFrom } from '../review/invalidate';

/** Merges `patch` into the project's settings; only outputs that depend on a changed value are discarded. */
export async function setProjectSettings(root: string, patch: ProjectSettings, opts: { keepFinal?: boolean } = {}): Promise<ProjectMeta> {
  patch = ProjectSettingsSchema.parse(patch);
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const old = meta.settings ?? {};
  const next: ProjectSettings = { ...old };
  if (patch.zoomStrength !== undefined) next.zoomStrength = patch.zoomStrength;
  if (patch.voice !== undefined) next.voice = patch.voice;
  if (patch.confidenceThreshold !== undefined) next.confidenceThreshold = patch.confidenceThreshold;
  const zoomChanged = patch.zoomStrength !== undefined && patch.zoomStrength !== (old.zoomStrength ?? 'balanced');
  const voiceChanged = patch.voice !== undefined && patch.voice !== old.voice;
  meta.settings = next;
  await writeJson(p.meta, meta);
  if (voiceChanged) await invalidateFrom(root, 'voice', opts);
  else if (zoomChanged) await invalidateFrom(root, 'zoom', opts);
  return readJson(p.meta, ProjectMetaSchema);
}
