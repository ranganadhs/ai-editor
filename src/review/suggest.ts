import type { GlossaryEntry, RecEvent, Transcript } from '../project/types';

export type SuggestionSource = 'screen' | 'glossary' | 'transcript';
export interface Suggestion {
  text: string;
  source: SuggestionSource;
}

const PRIORITY: Record<SuggestionSource, number> = { screen: 0, glossary: 1, transcript: 2 };
const NON_WORD = /[^\p{L}\p{N}\p{M}]+/u;
const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
const tokens = (text: string) => text.split(NON_WORD).filter((t) => t.length >= 2);

/** Optimal string alignment distance: insert, delete, substitute, or swap two neighbours. */
export function editDistance(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  const d: number[][] = Array.from({ length: x.length + 1 }, (_, i) => [i, ...Array<number>(y.length).fill(0)]);
  for (let j = 0; j <= y.length; j++) d[0][j] = j;
  for (let i = 1; i <= x.length; i++) {
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[x.length][y.length];
}

function followCase(input: string, candidate: string): string {
  const letters = [...input].filter((c) => /\p{L}/u.test(c));
  if (letters.length > 1 && letters.every((c) => c === c.toUpperCase())) return candidate.toUpperCase();
  if (/^\p{Lu}/u.test(input)) return candidate.charAt(0).toUpperCase() + candidate.slice(1);
  return candidate.toLowerCase();
}

/**
 * Likely corrections for a word the speech model was unsure about, taken from what was on screen (clicked
 * elements), the glossary, and confident words elsewhere in the transcript.
 */
export function suggestWords(
  word: string,
  ctx: { events: RecEvent[]; glossary: GlossaryEntry[]; transcript: Transcript },
  max = 4,
): Suggestion[] {
  const input = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  const nw = normalize(input);
  if (!nw) return [];

  const candidates: Suggestion[] = [];
  for (const e of ctx.events) if (e.type === 'click' && e.text) for (const t of tokens(e.text)) candidates.push({ text: t, source: 'screen' });
  for (const g of ctx.glossary) for (const t of tokens(g.term)) candidates.push({ text: t, source: 'glossary' });
  for (const w of ctx.transcript.words) {
    if (w.confidence !== undefined && w.confidence >= 0.8) for (const t of tokens(w.text)) candidates.push({ text: t, source: 'transcript' });
  }

  const scored: { s: Suggestion; dist: number }[] = [];
  for (const c of candidates) {
    const nc = normalize(c.text);
    if (!nc) continue;
    if (nc === nw) {
      // only the screen and the glossary say how something is really spelled; elsewhere in the transcript it is just the same word
      if (c.text !== input && c.source !== 'transcript') scored.push({ s: { text: c.text, source: c.source }, dist: 0 }); // casing/spelling fix
      continue;
    }
    const dist = editDistance(nw, nc);
    if (dist <= 3 && dist / Math.max([...nw].length, [...nc].length) <= 0.5) {
      scored.push({ s: { text: followCase(input, c.text), source: c.source }, dist });
    }
  }
  scored.sort((a, b) => PRIORITY[a.s.source] - PRIORITY[b.s.source] || a.dist - b.dist || a.s.text.localeCompare(b.s.text));

  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const { s } of scored) {
    const key = s.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
    if (out.length >= max) break;
  }
  return out;
}
