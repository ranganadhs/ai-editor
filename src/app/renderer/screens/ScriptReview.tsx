import { useEffect, useMemo, useRef, useState } from 'react';
import type { GlossaryEntry, ScriptReview as Review, VoiceInfo } from '../../api';
import { useApi } from '../apiContext';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Header } from '../components/Header';
import { ReviewTabs } from '../components/ReviewTabs';
import { StateView } from '../components/StateView';
import { formatDuration } from '../format';
import { useAsync } from '../hooks/useAsync';
import { useProject } from '../hooks/useProject';
import type { Route } from '../router';

const FILLER = /^(um+|uh+|er+|erm|ah+|hmm+)$/i;

/** "So, um, today" with the filler words picked out in amber. */
function Said({ raw }: { raw: string }) {
  return (
    <>
      {raw.split(/(\s+)/).map((tok, i) => {
        const m = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su.exec(tok)!;
        if (!FILLER.test(m[2])) return <span key={i}>{tok}</span>;
        return (
          <span key={i}>
            {m[1]}
            <span data-filler="true" className="text-warn">{m[2]}</span>
            {m[3]}
          </span>
        );
      })}
    </>
  );
}

const flagText = (flag: string) => {
  const m = /^unsupported:\s*(.+)$/.exec(flag);
  return m ? `${m[1].split(/,\s*/).map((t) => `“${t}”`).join(', ')} wasn’t said or clicked. Is it right?` : flag;
};

export function ScriptReview({ root, onNavigate }: { root: string; onNavigate: (r: Route) => void }) {
  const api = useApi();
  const project = useProject(root);
  const loaded = useAsync(() => api.script.get(root), [api, root]);
  const [review, setReview] = useState<Review | null>(null);
  const [editing, setEditing] = useState<{ id: number; draft: string } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [voices, setVoices] = useState<VoiceInfo[]>([]);
  const [voice, setVoice] = useState('');
  const [glossary, setGlossary] = useState<GlossaryEntry[]>([]);
  const [adding, setAdding] = useState<{ term: string; spoken: string } | null>(null);
  const [sampleUrl, setSampleUrl] = useState<string | undefined>();
  const audio = useRef<HTMLAudioElement>(null);
  const rows = useRef<Record<string, HTMLElement | null>>({});

  const loadedData = loaded.state === 'ready' ? loaded.data : null;
  useEffect(() => {
    if (loadedData) setReview(loadedData);
  }, [loadedData]);
  useEffect(() => {
    void api.settings.voices().then(setVoices, () => {});
    void api.settings.get(root).then((s) => setVoice(s.voice ?? ''), () => {});
    void api.transcript.get(root).then((t) => setGlossary(t.glossary), () => {});
  }, [api, root]);
  const currentVoice = voice || voices[0]?.id || '';
  useEffect(() => {
    if (sampleUrl) void audio.current?.play();
  }, [sampleUrl]);

  const fail = (e: unknown) => setProblem(e instanceof Error ? e.message : String(e));
  const flagged = useMemo(() => (review?.beats ?? []).map((b, i) => ({ b, i })).filter(({ b }) => b.flags.length > 0), [review]);
  const needLook = flagged.length + (review?.dropped.length ?? 0);

  const saveEdit = async () => {
    if (!editing) return;
    try {
      setReview(await api.script.editBeat(root, editing.id, editing.draft));
      setEditing(null);
    } catch (e) {
      fail(e);
    }
  };
  const goto = (key: string) => rows.current[key]?.scrollIntoView?.({ block: 'center' });

  const writeAgain = async () => {
    if (!window.confirm('This replaces your edits to the script.')) return;
    try {
      await api.jobs.rewriteAgain(root);
      onNavigate({ name: 'job', root, kind: 'process' });
    } catch (e) {
      fail(e);
    }
  };
  const approve = async () => {
    try {
      await api.script.approve(root);
      await api.jobs.makeClip(root);
      onNavigate({ name: 'job', root, kind: 'make' });
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <Header title={project?.name ?? 'Project'} subtitle="Script ready for review" tone="warn" step={3} onBack={() => onNavigate({ name: 'home' })} />
      <StateView state={loaded}>
        {() =>
          review && (
            <div className="flex min-h-0 flex-1">
              <section className="flex min-w-0 flex-1 flex-col">
                <div className="flex-1 overflow-auto p-8">
                  <div className="mb-6 flex items-start justify-between">
                    <div>
                      <h1 className="text-3xl font-bold">Check the script</h1>
                      <p className="mt-1 text-sm text-muted">Left: what you said. Right: the narration we’ll voice. Click any line to edit it.</p>
                    </div>
                    <ReviewTabs tab="script" root={root} onNavigate={onNavigate} />
                  </div>
                  <div className="mb-6 flex flex-col gap-3">
                    {problem && <Banner tone="error">{problem}</Banner>}
                    {review.beats.length === 0 && <Banner tone="warn" title="The script is empty">Nothing was kept from what you said. Restore a line below or write the script again.</Banner>}
                    {review.beats.length > 0 && review.beats.every((b) => b.source === 'fallback') && (
                      <Banner tone="warn">The writing model could not be used, so this is a plain cleanup of what you said.</Banner>
                    )}
                    {review.beats.length > 0 &&
                      (needLook > 0 ? (
                        <Banner
                          tone="warn"
                          title={needLook === 1 ? '1 thing needs a look before we record the voice' : `${needLook} things need a look before we record the voice`}
                          action={
                            <span className="flex gap-2">
                              {flagged[0] && <Button onClick={() => goto(`b${flagged[0].b.id}`)}>{`Go to line ${flagged[0].i + 1}`}</Button>}
                              {review.dropped[0] && <Button onClick={() => goto(`d${review.dropped[0].id}`)}>Go to dropped line</Button>}
                            </span>
                          }
                        />
                      ) : (
                        <Banner title="Nothing needs a look. Read it through, then approve." />
                      ))}
                  </div>
                  <div className="overflow-hidden rounded-xl border border-line bg-surface">
                    <div className="grid grid-cols-[80px_1fr_1.2fr] border-b border-line px-5 py-3 text-xs font-semibold uppercase tracking-wider text-muted">
                      <span>Line</span><span>What you said</span><span>Narration</span>
                    </div>
                    {review.beats.map((b, i) => (
                      <div
                        key={b.id}
                        ref={(el) => void (rows.current[`b${b.id}`] = el)}
                        data-row
                        data-flagged={b.flags.length > 0 ? 'true' : 'false'}
                        className={`grid grid-cols-[80px_1fr_1.2fr] gap-4 border-b border-line px-5 py-4 ${b.flags.length ? 'bg-warn/5' : ''}`}
                      >
                        <div>
                          <p className="text-sm font-semibold">{i + 1}</p>
                          <p className="font-mono text-xs text-muted">{formatDuration(b.srcStart)}</p>
                        </div>
                        <p className="text-sm text-muted"><Said raw={b.raw} /></p>
                        <div>
                          {editing?.id === b.id ? (
                            <textarea
                              autoFocus
                              aria-label={`Narration line ${i + 1}`}
                              value={editing.draft}
                              onChange={(e) => setEditing({ id: b.id, draft: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                  e.preventDefault();
                                  void saveEdit();
                                }
                                if (e.key === 'Escape') setEditing(null);
                              }}
                              className="w-full rounded-lg border border-accent bg-bg p-2 text-sm outline-none"
                            />
                          ) : (
                            <p className="cursor-text text-base" onClick={() => setEditing({ id: b.id, draft: b.text })}>{b.text}</p>
                          )}
                          {b.flags.map((f) => (
                            <span key={f} className="mt-2 inline-block rounded-md border border-warn/40 bg-warn/10 px-2 py-1 text-xs text-warn">{flagText(f)}</span>
                          ))}
                        </div>
                      </div>
                    ))}
                    {review.dropped.map((d) => (
                      <div key={d.id} ref={(el) => void (rows.current[`d${d.id}`] = el)} className="flex items-center justify-between gap-4 bg-rec/5 px-5 py-4">
                        <div>
                          <p className="text-sm font-semibold">Left out of the script: “{d.raw}”</p>
                          <p className="text-xs text-muted">We weren’t sure this was meant for the video. Put it back if it was.</p>
                        </div>
                        <Button onClick={() => void api.script.restore(root, d.id).then(setReview, fail)}>Restore line</Button>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="flex items-center justify-between border-t border-line px-8 py-4">
                  <div>
                    <p className="text-sm font-semibold">{`${review.summary.lines} ${review.summary.lines === 1 ? 'line' : 'lines'} · about ${review.summary.seconds} seconds of narration`}</p>
                    <p className="text-xs text-muted">Nothing is voiced or rendered until you approve.</p>
                  </div>
                  <div className="flex gap-3">
                    <Button onClick={() => void writeAgain()}>Write it again</Button>
                    <Button variant="primary" disabled={review.beats.length === 0} onClick={() => void approve()}>Approve &amp; make the clip</Button>
                  </div>
                </div>
              </section>

              <aside className="w-[340px] shrink-0 overflow-auto border-l border-line bg-surface p-6">
                <h2 className="mb-4 text-lg font-semibold">Narration voice</h2>
                <select
                  aria-label="Narration voice"
                  value={currentVoice}
                  onChange={(e) => {
                    setVoice(e.target.value);
                    void api.settings.set(root, { voice: e.target.value }).catch(fail);
                  }}
                  className="mb-1 h-10 w-full rounded-lg border border-line bg-bg px-3 text-sm"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
                <p className="mb-3 text-xs text-muted">{voices.find((v) => v.id === currentVoice)?.description}</p>
                <Button className="mb-6 w-full" onClick={() => void api.settings.voiceSample(currentVoice).then((u) => { setSampleUrl(undefined); setTimeout(() => setSampleUrl(u), 0); }, fail)}>Hear a sample</Button>
                <audio ref={audio} src={sampleUrl} />

                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Pronunciation</h3>
                  <Button variant="ghost" className="!p-0" onClick={() => setAdding({ term: '', spoken: '' })}>+ Add</Button>
                </div>
                <p className="mb-3 mt-1 text-xs text-muted">Teach the voice how to say product names and acronyms.</p>
                {adding && (
                  <form
                    className="mb-3 flex flex-col gap-2"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const term = adding.term.trim();
                      const spoken = adding.spoken.trim();
                      if (!term || !spoken) return;
                      void api.transcript.addTerm(root, { term, spoken }).then((g) => {
                        setGlossary(g);
                        setAdding(null);
                      }, fail);
                    }}
                  >
                    <input aria-label="Word" value={adding.term} onChange={(e) => setAdding({ ...adding, term: e.target.value })} className="h-9 rounded-lg border border-line bg-bg px-3 text-sm" />
                    <input aria-label="Say it as" value={adding.spoken} onChange={(e) => setAdding({ ...adding, spoken: e.target.value })} className="h-9 rounded-lg border border-line bg-bg px-3 text-sm" />
                    <Button type="submit" variant="primary">Save</Button>
                  </form>
                )}
                <div className="space-y-2">
                  {glossary.filter((g) => g.spoken).map((g) => (
                    <div key={g.term} className="flex items-center justify-between rounded-lg border border-line bg-raised px-3 py-2 text-sm">
                      <span>{g.term}</span>
                      <span className="flex items-center gap-2 text-cyan">→ <span>{g.spoken}</span></span>
                    </div>
                  ))}
                </div>
              </aside>
            </div>
          )
        }
      </StateView>
    </div>
  );
}
