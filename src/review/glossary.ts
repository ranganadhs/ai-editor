import { projectPaths } from '../project/paths';
import { readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, type GlossaryEntry } from '../project/types';
import { invalidateFrom } from './invalidate';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Adds a term (or updates the spoken form of an existing one). Terms already feed the speech recognizer's hints
 * and the voice's pronunciation; only a changed spoken form affects narration that was already voiced.
 */
export async function addGlossaryTerm(root: string, entry: GlossaryEntry): Promise<GlossaryEntry[]> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const withSpoken = (term: string): GlossaryEntry => (entry.spoken ? { term, spoken: entry.spoken } : { term });
  const i = meta.glossary.findIndex((g) => same(g.term, entry.term));
  let spokenChanged = false;
  if (i >= 0) {
    spokenChanged = meta.glossary[i].spoken !== entry.spoken;
    meta.glossary[i] = withSpoken(meta.glossary[i].term);
  } else {
    meta.glossary.push(withSpoken(entry.term));
  }
  await writeJson(p.meta, meta);
  if (spokenChanged) await invalidateFrom(root, 'voice');
  return meta.glossary;
}

export async function removeGlossaryTerm(root: string, term: string): Promise<GlossaryEntry[]> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const removed = meta.glossary.find((g) => same(g.term, term));
  meta.glossary = meta.glossary.filter((g) => !same(g.term, term));
  await writeJson(p.meta, meta);
  if (removed?.spoken) await invalidateFrom(root, 'voice');
  return meta.glossary;
}
