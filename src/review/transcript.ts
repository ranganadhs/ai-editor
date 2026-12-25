import { copyFile, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { FILLERS } from '../core/guard';
import { projectPaths } from '../project/paths';
import { readJson, writeJson } from '../project/store';
import { TranscriptSchema, type Transcript, type Word } from '../project/types';
import { invalidateFrom } from './invalidate';
import { groupWordIndexes } from '../stages/rewrite';

export const DEFAULT_UNSURE_THRESHOLD = 0.55;

export interface LineWord {
  index: number;
  text: string;
  confidence?: number;
  edited?: boolean;
  unsure: boolean;
}
export interface TranscriptLine {
  id: number;
  startMs: number;
  endMs: number;
  words: LineWord[];
}
export interface UnsureGroup {
  key: string;
  text: string;
  count: number;
  minConfidence: number;
  indexes: number[];
}

/** lowercase letters and digits only: "Costumer," and "costumer" are the same word */
const normalize = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const isFiller = (text: string) => FILLERS.has(text.toLowerCase().replace(/[^a-z]/g, ''));
const isUnsure = (w: Word, threshold: number) =>
  w.confidence !== undefined && w.confidence < threshold && !w.edited && !isFiller(w.text);

export function transcriptLines(t: Transcript, threshold = DEFAULT_UNSURE_THRESHOLD): TranscriptLine[] {
  return groupWordIndexes(t.words).map((idx, id) => ({
    id,
    startMs: t.words[idx[0]].start,
    endMs: t.words[idx[idx.length - 1]].end,
    words: idx.map((i) => ({
      index: i,
      text: t.words[i].text,
      confidence: t.words[i].confidence,
      edited: t.words[i].edited,
      unsure: isUnsure(t.words[i], threshold),
    })),
  }));
}

export function unsureGroups(t: Transcript, threshold = DEFAULT_UNSURE_THRESHOLD): UnsureGroup[] {
  const groups = new Map<string, UnsureGroup>();
  t.words.forEach((w, i) => {
    if (!isUnsure(w, threshold)) return;
    const key = normalize(w.text);
    if (!key) return;
    const g = groups.get(key);
    const conf = w.confidence as number;
    if (g) {
      g.count++;
      g.minConfidence = Math.min(g.minConfidence, conf);
      g.indexes.push(i);
    } else {
      groups.set(key, { key, text: splitPunct(w.text).core, count: 1, minConfidence: conf, indexes: [i] });
    }
  });
  return [...groups.values()].sort((a, b) => a.minConfidence - b.minConfidence);
}

function splitPunct(text: string): { lead: string; core: string; trail: string } {
  const m = text.match(/^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su);
  return { lead: m?.[1] ?? '', core: m?.[2] ?? text, trail: m?.[3] ?? '' };
}

/** Typed capitals win; otherwise the new word copies the old word's style (Capitalized or ALL CAPS). */
function matchCase(oldCore: string, typed: string): string {
  if (/\p{Lu}/u.test(typed)) return typed;
  if (oldCore.length > 1 && oldCore === oldCore.toUpperCase() && /\p{L}/u.test(oldCore)) return typed.toUpperCase();
  if (/^\p{Lu}/u.test(oldCore)) return typed.charAt(0).toUpperCase() + typed.slice(1);
  return typed;
}

/** Splits [start, end] evenly among `texts`; the last piece ends exactly at `end`. */
function spread(texts: string[], start: number, end: number): Word[] {
  const n = texts.length;
  const bound = (i: number) => (i === n ? end : start + Math.round(((end - start) * i) / n));
  return texts.map((text, i) => ({ text, start: bound(i), end: bound(i + 1), confidence: 1, edited: true }));
}

function replacement(old: Word, newText: string): Word[] {
  const tokens = newText.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];
  const { lead, core, trail } = splitPunct(old.text);
  tokens[0] = matchCase(core, tokens[0]);
  tokens[0] = lead + tokens[0];
  tokens[tokens.length - 1] = tokens[tokens.length - 1] + trail;
  return spread(tokens, old.start, old.end);
}

export function applyWordEdit(t: Transcript, index: number, newText: string, opts: { similar?: boolean } = {}): Transcript {
  const target = t.words[index];
  if (!target) throw new Error(`no word at index ${index}`);
  const key = normalize(target.text);
  const hit = (w: Word, i: number) => (opts.similar ? normalize(w.text) === key : i === index);
  return { words: t.words.flatMap((w, i) => (hit(w, i) ? replacement(w, newText) : [{ ...w }])) };
}

export function replaceLineText(t: Transcript, lineId: number, newText: string): Transcript {
  const group = groupWordIndexes(t.words)[lineId];
  if (!group) throw new Error(`no line ${lineId}`);
  const first = group[0];
  const last = group[group.length - 1];
  const tokens = newText.trim().split(/\s+/).filter(Boolean);
  const fresh = tokens.length ? spread(tokens, t.words[first].start, t.words[last].end) : [];
  return { words: [...t.words.slice(0, first).map((w) => ({ ...w })), ...fresh, ...t.words.slice(last + 1).map((w) => ({ ...w }))] };
}

/** Writes work/transcript.json; the very first save also keeps the untouched original next to it. */
export async function saveTranscript(root: string, t: Transcript): Promise<void> {
  const p = projectPaths(root);
  const original = join(dirname(p.transcript), 'transcript.original.json');
  const hasOriginal = await stat(original).then(() => true, () => false);
  if (!hasOriginal) await copyFile(p.transcript, original).catch(() => {});
  await writeJson(p.transcript, t);
}

/**
 * Applies an edit to the saved transcript. Everything built from the old text (script, voice, timing, zooms,
 * render) is discarded, so the next run starts again from the rewrite.
 */
export async function editTranscript(root: string, fn: (t: Transcript) => Transcript): Promise<Transcript> {
  const p = projectPaths(root);
  const next = fn(await readJson(p.transcript, TranscriptSchema));
  await saveTranscript(root, next);
  await invalidateFrom(root, 'rewrite');
  return next;
}

/**
 * "Fix this word everywhere": finds the first word that matches `wrong` (ignoring case and punctuation) and
 * applies the correction to all of them. Returns how many words matched; with none, nothing is touched.
 */
export async function fixWord(root: string, wrong: string, right: string): Promise<number> {
  const p = projectPaths(root);
  const t = await readJson(p.transcript, TranscriptSchema);
  const key = normalize(wrong);
  if (!key) return 0;
  const first = t.words.findIndex((w) => normalize(w.text) === key);
  if (first < 0) return 0;
  const count = t.words.filter((w) => normalize(w.text) === key).length;
  await editTranscript(root, (cur) => applyWordEdit(cur, first, right, { similar: true }));
  return count;
}
