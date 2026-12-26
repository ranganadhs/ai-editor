import { useEffect, useMemo, useRef, useState } from 'react';
import type { TranscriptReview } from '../../api';
import { useApi } from '../apiContext';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Header } from '../components/Header';
import { ReviewTabs } from '../components/ReviewTabs';
import { StateView } from '../components/StateView';
import { WordFixPopover } from '../components/WordFixPopover';
import { formatDuration } from '../format';
import { useAsync } from '../hooks/useAsync';
import { useProject } from '../hooks/useProject';
import type { Route } from '../router';

export function Heard({ root, onNavigate }: { root: string; onNavigate: (r: Route) => void }) {
  const api = useApi();
  const project = useProject(root);
  const loaded = useAsync(() => api.transcript.get(root), [api, root]);
  const [review, setReview] = useState<TranscriptReview | null>(null);
  const [fixing, setFixing] = useState<number | null>(null); // word index
  const [active, setActive] = useState(-1);
  const [plain, setPlain] = useState(false);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [adding, setAdding] = useState(false);
  const [newTerm, setNewTerm] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | undefined>();
  const audio = useRef<HTMLAudioElement>(null);
  const stopAt = useRef<number | null>(null);

  const loadedData = loaded.state === 'ready' ? loaded.data : null;
  useEffect(() => {
    if (loadedData) setReview(loadedData);
  }, [loadedData]);
  useEffect(() => {
    void api.transcript.audioUrl(root).then(setAudioUrl, () => {});
  }, [api, root]);

  const unsureIndexes = useMemo(() => (review?.lines ?? []).flatMap((l) => l.words.filter((w) => w.unsure).map((w) => w.index)), [review]);
  const groupOf = (index: number) => review?.groups.find((g) => g.indexes.includes(index));
  const fail = (e: unknown) => setProblem(e instanceof Error ? e.message : String(e));

  const playLine = (startMs: number, endMs: number) => {
    const el = audio.current;
    if (!el) return;
    el.currentTime = startMs / 1000;
    stopAt.current = endMs / 1000;
    void el.play();
  };

  const next = () => {
    if (unsureIndexes.length === 0) return;
    const pos = unsureIndexes.indexOf(active);
    const idx = unsureIndexes[(pos + 1) % unsureIndexes.length];
    setActive(idx);
    document.querySelector(`[data-word-index="${idx}"]`)?.scrollIntoView?.({ block: 'center' });
  };

  const looksRight = async () => {
    try {
      await api.jobs.rewriteAgain(root);
      onNavigate({ name: 'job', root, kind: 'process' });
    } catch (e) {
      fail(e);
    }
  };

  const fixOpen = fixing !== null && review ? review.lines.flatMap((l) => l.words).find((w) => w.index === fixing) : undefined;

  return (
    <div className="flex h-full flex-col">
      <Header title={project?.name ?? 'Project'} subtitle="Transcript ready for review" tone="warn" step={3} onBack={() => onNavigate({ name: 'home' })} />
      <StateView state={loaded} isEmpty={() => !!review && review.lines.length === 0} empty={<p className="p-10 text-muted">There is no transcript to check.</p>}>
        {() =>
          review && (
            <div className="flex min-h-0 flex-1">
              <section className="flex min-w-0 flex-1 flex-col">
                <div className="flex-1 overflow-auto p-8">
                  <div className="mb-6 flex items-start justify-between">
                    <div>
                      <h1 className="text-3xl font-bold">Check what we heard</h1>
                      <p className="mt-1 text-sm text-muted">Accents can trip speech recognition. Fix any wrong words here — the script is written from this text.</p>
                    </div>
                    <ReviewTabs tab="heard" root={root} onNavigate={onNavigate} />
                  </div>
                  {problem && <div className="mb-4"><Banner tone="error">{problem}</Banner></div>}
                  <div className="mb-6">
                    <Banner
                      tone={review.unsureCount ? 'warn' : 'info'}
                      title={review.unsureCount ? `${review.unsureCount} ${review.unsureCount === 1 ? 'word' : 'words'} we’re not sure we heard right` : 'Nothing looks doubtful. Give it a quick read anyway.'}
                      action={review.unsureCount ? <Button onClick={next}>↓ Next unsure word</Button> : undefined}
                    >
                      {review.unsureCount ? 'Highlighted in amber. Click one to fix it, or leave it if it’s correct.' : undefined}
                    </Banner>
                  </div>
                  <div className="rounded-xl border border-line bg-surface">
                    {review.lines.map((line) => (
                      <div key={line.id} className="flex items-start gap-4 border-b border-line px-5 py-4 last:border-b-0">
                        <span className="w-10 pt-1 font-mono text-xs text-muted">{formatDuration(line.startMs)}</span>
                        <Button aria-label={`Play line ${line.id + 1}`} onClick={() => playLine(line.startMs, line.endMs)} className="!h-8 !w-8 !rounded-full !p-0">▷</Button>
                        {plain ? (
                          <div className="flex flex-1 flex-col gap-2">
                            <textarea
                              aria-label={`Line ${line.id + 1}`}
                              value={drafts[line.id] ?? line.words.map((w) => w.text).join(' ')}
                              onChange={(e) => setDrafts((d) => ({ ...d, [line.id]: e.target.value }))}
                              className="min-h-[60px] rounded-lg border border-line bg-bg p-2 text-sm outline-none focus:border-accent"
                            />
                            <Button
                              aria-label="Save line"
                              className="self-end"
                              onClick={() =>
                                void api.transcript.setLineText(root, line.id, drafts[line.id] ?? line.words.map((w) => w.text).join(' ')).then((r) => {
                                  setReview(r);
                                  setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([k]) => Number(k) !== line.id)));
                                }, fail)
                              }
                            >
                              Save line
                            </Button>
                          </div>
                        ) : (
                          <p className="flex flex-1 flex-wrap gap-x-1.5 gap-y-1 text-base">
                            {line.words.map((w) => (
                              <span
                                key={w.index}
                                data-word
                                data-word-index={w.index}
                                data-unsure={w.unsure ? 'true' : 'false'}
                                data-active={active === w.index ? 'true' : 'false'}
                                role="button"
                                tabIndex={0}
                                onClick={() => setFixing(w.index)}
                                onKeyDown={(e) => e.key === 'Enter' && setFixing(w.index)}
                                className={`cursor-pointer rounded px-1 ${w.unsure ? 'border border-warn/50 bg-warn/10 text-warn' : 'hover:bg-raised'} ${active === w.index ? 'ring-2 ring-accent' : ''}`}
                              >
                                {w.text}
                              </span>
                            ))}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between border-t border-line px-8 py-4">
                  <p className="text-xs text-muted">Click ▷ on a line to hear your original recording.</p>
                  <div className="flex gap-3">
                    <Button onClick={() => setPlain((p) => !p)}>{plain ? 'Done editing' : 'Edit as plain text'}</Button>
                    <Button variant="primary" onClick={() => void looksRight()}>Looks right — write the script</Button>
                  </div>
                </div>
              </section>

              <aside className="w-[340px] shrink-0 overflow-auto border-l border-line bg-surface p-6">
                <h2 className="mb-4 text-lg font-semibold">Unsure words</h2>
                {review.groups.length === 0 && <p className="text-sm text-muted">No doubtful words.</p>}
                {review.groups.map((g) => (
                  <div key={g.key} className="mb-5 border-b border-line pb-4">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-warn">{g.count > 1 ? `${g.text} ×${g.count}` : g.text}</span>
                      <span className="font-mono text-xs text-muted">{Math.round(g.minConfidence * 100)}% sure</span>
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-sm text-cyan">{g.suggestions[0] ? `↳ ${g.suggestions[0].text}` : ''}</span>
                      <Button className="!px-3 !py-1" onClick={() => setFixing(g.indexes[0])}>Fix</Button>
                    </div>
                  </div>
                ))}
                <div className="mt-6 flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Teach it your words</h3>
                  <Button variant="ghost" className="!p-0" onClick={() => setAdding(true)}>+ Add</Button>
                </div>
                <p className="mb-3 mt-1 text-xs text-muted">Product names and jargon make recognition better next time.</p>
                {adding && (
                  <form
                    className="mb-3"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const term = newTerm.trim();
                      if (!term) return;
                      void api.transcript.addTerm(root, { term }).then((g) => {
                        setReview((r) => r && { ...r, glossary: g });
                        setNewTerm('');
                        setAdding(false);
                      }, fail);
                    }}
                  >
                    <input aria-label="New word" autoFocus value={newTerm} onChange={(e) => setNewTerm(e.target.value)} className="h-9 w-full rounded-lg border border-line bg-bg px-3 text-sm outline-none focus:border-accent" />
                  </form>
                )}
                <div className="flex flex-wrap gap-2">
                  {review.glossary.map((g) => (
                    <span key={g.term} className="inline-flex items-center gap-1 rounded-lg border border-line bg-raised px-3 py-1 text-sm">
                      {g.term}
                      <button aria-label={`Remove ${g.term}`} className="text-muted hover:text-ink" onClick={() => void api.transcript.removeTerm(root, g.term).then((gl) => setReview((r) => r && { ...r, glossary: gl }), fail)}>×</button>
                    </span>
                  ))}
                </div>
              </aside>
            </div>
          )
        }
      </StateView>

      {fixOpen && review && (
        <WordFixPopover
          key={fixOpen.index}
          original={fixOpen.text}
          suggestions={groupOf(fixOpen.index)?.suggestions ?? []}
          similarCount={groupOf(fixOpen.index)?.count ?? 1}
          onClose={() => setFixing(null)}
          onApply={async (text, similar) => {
            const r = await api.transcript.fixWord(root, fixOpen.index, text, similar);
            setReview(r);
            setFixing(null);
          }}
        />
      )}
      <audio
        ref={audio}
        src={audioUrl}
        onTimeUpdate={() => {
          const el = audio.current;
          if (el && stopAt.current !== null && el.currentTime >= stopAt.current) {
            el.pause();
            stopAt.current = null;
          }
        }}
      />
    </div>
  );
}
