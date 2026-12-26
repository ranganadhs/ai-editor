import { useState } from 'react';
import type { TranscriptReview } from '../../api';
import { Button } from './Button';

type Suggestion = TranscriptReview['groups'][number]['suggestions'][number];

/** "Fix this word": a text box, suggestion chips (cyan = the word is on screen in the recording) and a similar-words switch. */
export function WordFixPopover({ original, suggestions, similarCount, onApply, onClose }: {
  original: string;
  suggestions: Suggestion[];
  similarCount: number;
  onApply: (text: string, similar: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const [text, setText] = useState(original);
  const [similar, setSimilar] = useState(similarCount > 1);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const apply = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await onApply(text, similar);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div role="dialog" aria-label="Fix this word" onKeyDown={(e) => e.key === 'Escape' && onClose()} className="fixed left-1/2 top-40 z-10 w-[420px] -translate-x-1/2 rounded-2xl border border-accent bg-surface p-5 shadow-2xl">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Fix this word</p>
      <div className="mb-4 flex items-center rounded-lg border border-accent bg-bg px-3">
        <input
          autoFocus
          aria-label="Fix this word"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void apply()}
          className="h-10 flex-1 bg-transparent text-sm outline-none"
        />
        <span className="text-xs text-muted">was “{original}”</span>
      </div>
      {suggestions.length > 0 && (
        <>
          <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted">Suggestions</p>
          <div className="mb-2 flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <button
                key={s.text}
                data-source={s.source}
                onClick={() => setText(s.text)}
                className={`rounded-lg border px-3 py-1.5 text-sm ${s.source === 'screen' ? 'border-cyan/50 bg-cyan/10 text-cyan' : 'border-line bg-raised'}`}
              >
                {s.text}
                {s.source === 'screen' && <span aria-hidden> ▭</span>}
              </button>
            ))}
          </div>
          <p className="mb-4 text-xs text-muted">Cyan = this word appears on your screen in the recording.</p>
        </>
      )}
      {similarCount > 1 && (
        <label className="mb-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={similar} onChange={(e) => setSimilar(e.target.checked)} />
          Fix all {similarCount} similar words
        </label>
      )}
      {problem && <p role="alert" className="mb-3 text-sm text-rec">{problem}</p>}
      <div className="flex justify-end gap-2">
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={busy || !text.trim()} onClick={() => void apply()}>Apply</Button>
      </div>
    </div>
  );
}
