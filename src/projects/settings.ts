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
  if (patch.source !== undefined) next.source = patch.source;
  if (patch.quality !== undefined) next.quality = patch.quality;
  if (patch.spotlight !== undefined) next.spotlight = patch.spotlight;
  const zoomChanged = patch.zoomStrength !== undefined && patch.zoomStrength !== (old.zoomStrength ?? 'balanced');
  const voiceChanged = patch.voice !== undefined && patch.voice !== old.voice;
  const renderChanged =
    (patch.source !== undefined && patch.source !== (old.source ?? 'auto')) ||
    (patch.quality !== undefined && patch.quality !== (old.quality ?? 'standard'));
  // the spotlight reads the camera plan's shots, which older plans lack, so it re-plans too
  const spotlightChanged = patch.spotlight !== undefined && patch.spotlight !== (old.spotlight ?? false);
  meta.settings = next;
  await writeJson(p.meta, meta);
  if (voiceChanged) await invalidateFrom(root, 'voice', opts);
  else if (zoomChanged || spotlightChanged) await invalidateFrom(root, 'zoom', opts);
  else if (renderChanged) await invalidateFrom(root, 'render', opts);
  return readJson(p.meta, ProjectMetaSchema);
}

/** Checks the `--source` / `--quality` command-line values; a wrong value names the flag and what is allowed. */
export function parseRenderFlags(v: { source?: string; quality?: string; spotlight?: string }): { ok: true; patch: ProjectSettings } | { ok: false; message: string } {
  const patch: ProjectSettings = {};
  if (v.source !== undefined) {
    if (v.source !== 'auto' && v.source !== 'pixel') return { ok: false, message: `--source must be auto or pixel (got '${v.source}')` };
    patch.source = v.source;
  }
  if (v.quality !== undefined) {
    if (v.quality !== 'standard' && v.quality !== 'high') return { ok: false, message: `--quality must be standard or high (got '${v.quality}')` };
    patch.quality = v.quality;
  }
  if (v.spotlight !== undefined) {
    if (v.spotlight !== 'on' && v.spotlight !== 'off') return { ok: false, message: `--spotlight must be on or off (got '${v.spotlight}')` };
    patch.spotlight = v.spotlight === 'on';
  }
  return { ok: true, patch };
}
