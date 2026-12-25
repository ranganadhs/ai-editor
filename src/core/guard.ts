export const FILLERS: ReadonlySet<string> = new Set(['um', 'umm', 'uh', 'uhh', 'er', 'erm', 'ah', 'hmm', 'hm']);
const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** Light, rule-based cleanup used as the fallback when the LLM output cannot be used. */
export function basicClean(raw: string): string {
  const tokens = raw
    .split(/\s+/)
    .filter(Boolean)
    .filter((t) => !FILLERS.has(t.toLowerCase().replace(/[^a-z]/g, '')));
  const out: string[] = [];
  for (const t of tokens) {
    const prev = out[out.length - 1];
    if (prev && norm(prev) === norm(t)) continue;
    out.push(t);
  }
  let s = out.join(' ').trim();
  if (!s) return '';
  s = s[0].toUpperCase() + s.slice(1);
  if (!/[.!?]$/.test(s)) s += '.';
  return s;
}

/**
 * Terms in `cleaned` that look like names or numbers (capitalized mid-sentence, or containing a digit)
 * but do not appear anywhere in the support texts (raw speech, screen events, glossary).
 */
export function findUnsupportedTerms(cleaned: string, support: string[]): string[] {
  const known = new Set(
    support
      .join(' ')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
  const found: string[] = [];
  for (const sentence of cleaned.split(/(?<=[.!?])\s+/)) {
    sentence
      .split(/\s+/)
      .filter(Boolean)
      .forEach((token, index) => {
        const core = token.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '').replace(/['’](s|ll|re|ve|d|m|t)$/i, '');
        if (!core || core === 'I') return;
        const candidate = (index > 0 && /^\p{Lu}/u.test(core)) || /\d/.test(core);
        if (!candidate) return;
        const parts = core.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
        if (parts.some((p) => !known.has(p)) && !found.includes(core)) found.push(core);
      });
  }
  return found;
}

const NEGATIONS = /\b(?:not|no|never|cannot|without|none|nothing|nobody|neither|nor)\b|n['’]t\b/gi;

/** Number of negation words; a drop between the speech and the cleaned text can flip the meaning. */
export function negationCount(text: string): number {
  return (text.match(NEGATIONS) ?? []).length;
}
