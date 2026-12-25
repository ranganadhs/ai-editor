import type { TranscriptReview } from './readModels';

const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
const pct = (c?: number) => (c === undefined ? '' : ` ${Math.round(c * 100)}%`);

/** Plain-text view of the transcript review for the terminal: unsure words are shown as [word 38%]. */
export function formatTranscriptReview(r: TranscriptReview): string {
  const out: string[] = [];
  for (const line of r.lines) {
    out.push(`Line ${line.id + 1}  (${clock(line.startMs)}–${clock(line.endMs)})`);
    out.push('  ' + line.words.map((w) => (w.unsure ? `[${w.text}${pct(w.confidence)}]` : w.text)).join(' '));
  }
  out.push('');
  if (r.groups.length === 0) {
    out.push('Nothing to check: every word was heard with confidence.');
    return out.join('\n');
  }
  out.push(`${r.unsureCount} word(s) to check:`);
  for (const g of r.groups) {
    const sug = g.suggestions.length ? g.suggestions.map((s) => `${s.text} (${s.source})`).join(', ') : 'no suggestion';
    out.push(`  ${g.text} ×${g.count}  ${Math.round(g.minConfidence * 100)}%  →  ${sug}`);
  }
  return out.join('\n');
}
