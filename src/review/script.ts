import { basicClean, findUnsupportedTerms } from '../core/guard';
import { projectPaths } from '../project/paths';
import { readEvents, readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, ScriptSchema, TranscriptSchema, type Script } from '../project/types';
import { parseUtterances, supportTexts } from '../stages/rewrite';
import { invalidateFrom } from './invalidate';

/**
 * Replaces the narration of one line. Empty text removes the line. The wording is re-checked against everything
 * that was said and clicked, so a term the person introduced stays flagged until they have seen it.
 */
export async function editBeatText(root: string, beatId: number, text: string): Promise<Script> {
  const p = projectPaths(root);
  const script = await readJson(p.script, ScriptSchema);
  const i = script.beats.findIndex((b) => b.id === beatId);
  if (i < 0) throw new Error(`no beat ${beatId} in ${p.script}`);
  const trimmed = text.trim();
  if (!trimmed) {
    script.beats.splice(i, 1);
  } else {
    const meta = await readJson(p.meta, ProjectMetaSchema);
    const transcript = await readJson(p.transcript, TranscriptSchema);
    const events = await readEvents(p.events).catch(() => []);
    const support = supportTexts(parseUtterances(transcript.words), events, meta.glossary);
    const unsupported = findUnsupportedTerms(trimmed, support);
    script.beats[i] = { ...script.beats[i], text: trimmed, source: 'llm', flags: unsupported.length ? [`unsupported: ${unsupported.join(', ')}`] : [] };
  }
  script.status = 'draft';
  await writeJson(p.script, script);
  await invalidateFrom(root, 'voice');
  return script;
}

/** Puts a line the model left out back into the script, in time order, using a light cleanup of what was said. */
export async function restoreDropped(root: string, id: number): Promise<Script> {
  const p = projectPaths(root);
  const script = await readJson(p.script, ScriptSchema);
  const d = script.dropped?.find((x) => x.id === id);
  if (!d) throw new Error(`no dropped line ${id} in ${p.script}`);
  script.beats.push({
    id: d.id,
    text: basicClean(d.raw) || d.raw,
    srcStart: d.srcStart,
    srcEnd: d.srcEnd,
    source: 'fallback',
    flags: [],
    raw: d.raw,
  });
  script.beats.sort((a, b) => a.srcStart - b.srcStart);
  script.dropped = script.dropped?.filter((x) => x.id !== id) ?? [];
  script.warnings = script.warnings?.filter((w) => !w.startsWith(`dropped utterance ${id}:`));
  script.status = 'draft';
  await writeJson(p.script, script);
  await invalidateFrom(root, 'voice');
  return script;
}
