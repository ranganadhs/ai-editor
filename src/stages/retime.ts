import { buildTimeMap } from '../core/timemap';
import { projectPaths } from '../project/paths';
import { readEvents, readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, ScriptSchema, VoiceManifestSchema, type TimeMap } from '../project/types';

export async function runRetime(root: string): Promise<TimeMap> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const script = await readJson(p.script, ScriptSchema);
  const manifest = await readJson(p.voiceManifest, VoiceManifestSchema);
  const events = await readEvents(p.events);

  const narrationMs = Object.fromEntries(manifest.beats.map((b) => [b.id, b.durationMs]));
  const beats = script.beats
    .filter((b) => narrationMs[b.id] !== undefined)
    .map(({ id, text, srcStart, srcEnd }) => ({ id, text, srcStart, srcEnd }));
  const timeMap = buildTimeMap({ beats, narrationMs, events, srcDurationMs: meta.srcDurationMs });
  await writeJson(p.timeMap, timeMap);
  return timeMap;
}
