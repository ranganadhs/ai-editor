import { useEffect, useState } from 'react';
import type { ProjectCard } from '../../api';
import { useApi } from '../apiContext';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { StateView } from '../components/StateView';
import { formatDay, formatDuration } from '../format';
import { useAsync } from '../hooks/useAsync';
import { routeForProject, type Route } from '../router';

// the six pipeline steps, in order (kept here so the renderer never imports engine code)
const STAGE_NAMES = ['transcribe', 'rewrite', 'voice', 'retime', 'zoom', 'render'] as const;

type Tone = 'ok' | 'warn' | 'accent' | 'muted' | 'error';
const TONE: Record<Tone, string> = {
  ok: 'bg-ok/15 text-ok',
  warn: 'bg-warn/15 text-warn',
  accent: 'bg-accent/15 text-accent',
  muted: 'bg-raised text-muted',
  error: 'bg-rec/15 text-rec',
};

function chip(card: ProjectCard): { text: string; tone: Tone } {
  if (card.job) {
    const n = card.job.stage ? STAGE_NAMES.indexOf(card.job.stage) + 1 : 0;
    return { text: `Processing ${n}/${STAGE_NAMES.length}`, tone: 'accent' };
  }
  switch (card.status) {
    case 'ready': return { text: 'Ready', tone: 'ok' };
    case 'transcript-review':
    case 'script-review': return { text: 'Needs your review', tone: 'warn' };
    case 'approved': return { text: 'Ready to make', tone: 'accent' };
    case 'recorded': return { text: 'Not processed yet', tone: 'muted' };
    case 'needs-recovery': return { text: 'Interrupted', tone: 'warn' };
    default: return { text: "Can't be opened", tone: 'error' };
  }
}

const waitsForReview = (c: ProjectCard) => !c.job && (c.status === 'transcript-review' || c.status === 'script-review');

export function Home({ onNavigate }: { onNavigate: (r: Route) => void }) {
  const api = useApi();
  const list = useAsync(() => api.projects.list(), [api]);
  const reload = list.state === 'ready' ? list.reload : list.state === 'error' ? list.retry : undefined;

  // a job that ends changes what the list should say
  useEffect(() => {
    return api.jobs.onEvent((e) => {
      if (e.type === 'done' || e.type === 'cancelled' || e.type === 'error' || e.type === 'stopped-for-review') reload?.();
    });
  }, [api, reload]);

  const [problem, setProblem] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await fn();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      reload?.();
    }
  };

  return (
    <div className="flex-1 overflow-auto p-10">
      <div className="mb-8 flex items-start justify-between">
        <div>
          <h1 className="text-3xl font-bold">Projects</h1>
          <p className="mt-1 text-sm text-muted">Record a website demo and get a finished clip.</p>
        </div>
        <Button variant="primary" onClick={() => onNavigate({ name: 'record' })}>New recording</Button>
      </div>
      {problem && <div className="mb-6"><Banner tone="error" title="That didn’t work">{problem}</Banner></div>}
      <StateView
        state={list}
        isEmpty={(d) => d.length === 0}
        empty={
          <Banner title="No projects yet" action={<Button variant="primary" onClick={() => onNavigate({ name: 'record' })}>New recording</Button>}>
            Record your first demo and it will show up here.
          </Banner>
        }
      >
        {(cards) => {
          const hero = cards.find(waitsForReview);
          const rest = cards.filter((c) => c !== hero);
          return (
            <>
              {hero && (
                <section className="mb-10 rounded-2xl border border-line bg-surface p-6">
                  <span className={`mb-3 inline-block rounded-full px-3 py-1 text-xs font-semibold ${TONE.warn}`}>Needs your review</span>
                  <h2 className="text-2xl font-bold">{hero.name}</h2>
                  <p className="mt-2 text-sm text-muted">
                    {hero.srcDurationMs !== null && `${formatDuration(hero.srcDurationMs)} recorded · `}
                    {hero.status === 'transcript-review'
                      ? `${hero.flagged ?? 0} words we're not sure about`
                      : `${hero.flagged ?? 0} lines flagged for a look`}
                  </p>
                  <div className="mt-5 flex gap-3">
                    <Button variant="primary" onClick={() => onNavigate(routeForProject(hero))}>
                      {hero.status === 'transcript-review' ? 'Check transcript' : 'Review script'}
                    </Button>
                    <Button onClick={() => void api.projects.reveal(hero.root)}>Open project</Button>
                  </div>
                </section>
              )}
              {rest.length > 0 && (
                <>
                  <h2 className="mb-4 text-lg font-semibold">Recent projects</h2>
                  <div className="grid grid-cols-3 gap-5">
                    {rest.map((c) => {
                      const ch = chip(c);
                      const route = routeForProject(c);
                      const openable = route.name !== 'home';
                      return (
                        <article key={c.id} className="rounded-2xl border border-line bg-surface p-4">
                          <div className="mb-3 h-28 rounded-lg bg-gradient-to-br from-accent/25 to-cyan/10" />
                          <h3 onClick={openable ? () => onNavigate(route) : undefined} className={`text-sm font-semibold ${openable ? 'cursor-pointer hover:underline' : ''}`}>{c.name}</h3>
                          <p className="mt-1 text-xs text-muted">
                            {c.srcDurationMs !== null && `${formatDuration(c.srcDurationMs)} · `}
                            {formatDay(c.createdAt)}
                          </p>
                          <div className="mt-3 flex items-center justify-between">
                            <span className={`rounded-full px-3 py-1 text-xs font-semibold ${TONE[ch.tone]}`}>{ch.text}</span>
                            {c.status === 'recorded' && !c.job && (
                              <Button variant="primary" onClick={() => void act(async () => { await api.jobs.process(c.root); onNavigate({ name: 'job', root: c.root, kind: 'process' }); })}>Process</Button>
                            )}
                            {c.status === 'needs-recovery' && !c.job && <Button onClick={() => void act(() => api.projects.recover(c.root))}>Recover</Button>}
                            {c.status === 'incomplete' && <Button onClick={() => void api.projects.reveal(c.root)}>Reveal</Button>}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </>
              )}
            </>
          );
        }}
      </StateView>
    </div>
  );
}
