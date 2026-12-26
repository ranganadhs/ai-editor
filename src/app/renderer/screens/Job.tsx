import { useEffect, useRef, useState } from 'react';
import type { JobEvent, JobKind, TranscriptReview } from '../../api';
import type { ScriptReview } from '../../api';
import type { StageName } from '../../../project/types';
import { useApi } from '../apiContext';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Header } from '../components/Header';
import { ProgressCard, type CardState } from '../components/ProgressCard';
import { formatDuration } from '../format';
import { routeForProject, stepFor, type Route } from '../router';

interface Step {
  stage: StageName;
  title: string;
  detail: string;
}
const STEPS: Record<JobKind, Step[]> = {
  process: [
    { stage: 'transcribe', title: 'Transcribing your speech', detail: 'Whisper small.en · runs on this Mac' },
    { stage: 'rewrite', title: 'Writing a clean script', detail: 'Qwen2.5 7B · fixes grammar, removes filler words, keeps your meaning' },
  ],
  make: [
    { stage: 'voice', title: 'Voicing the narration', detail: 'Kokoro · one line at a time' },
    { stage: 'retime', title: 'Fitting video to the voice', detail: 'Speeds up or holds frames so picture and words line up' },
    { stage: 'zoom', title: 'Planning zoom moments', detail: 'From your clicks and typing, with a cross-fade for each page change' },
    { stage: 'render', title: 'Rendering the video', detail: 'Draws every frame, mixes the voice, encodes MP4' },
  ],
  rerender: [
    { stage: 'zoom', title: 'Planning zoom moments', detail: 'From your clicks and typing, with a cross-fade for each page change' },
    { stage: 'render', title: 'Rendering the video', detail: 'Draws every frame, mixes the voice, encodes MP4' },
  ],
};

const FILLER = /^(um+|uh+|er+|erm|ah+|hmm+)[.,!?]*$/i;
type Cards = Partial<Record<StageName, { state: CardState; fraction: number | null; detail?: string }>>;

export function Job({ root, kind = 'process', onNavigate }: { root: string; kind?: JobKind; onNavigate: (r: Route) => void }) {
  const api = useApi();
  const steps = STEPS[kind];
  const [cards, setCards] = useState<Cards>({});
  const [name, setName] = useState('');
  const [duration, setDuration] = useState<number | null>(null);
  const [error, setError] = useState<{ stage: StageName; message: string } | null>(null);
  const [silent, setSilent] = useState(false);
  const [idle, setIdle] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [heard, setHeard] = useState<TranscriptReview | null>(null);
  const [script, setScript] = useState<ScriptReview | null>(null);
  const [voiceAt, setVoiceAt] = useState(0);
  const nav = useRef(onNavigate);
  nav.current = onNavigate;

  const patch = (stage: StageName, p: Partial<NonNullable<Cards[StageName]>>) =>
    setCards((c) => ({ ...c, [stage]: { state: 'waiting', fraction: null, ...c[stage], ...p } }));

  /** Opens the project where it really is on disk; false when there is nowhere to go. */
  const openByStatus = async (): Promise<boolean> => {
    const card = (await api.projects.list()).find((c) => c.root === root);
    if (!card) return false;
    const route = routeForProject({ ...card, job: null });
    if (route.name === 'home') return false;
    nav.current(route);
    return true;
  };

  useEffect(() => {
    let alive = true;
    void api.projects.list().then((list) => {
      const c = list.find((x) => x.root === root);
      if (alive && c) {
        setName(c.name);
        setDuration(c.srcDurationMs);
      }
    }, () => {});
    if (kind === 'make') void api.script.get(root).then((s) => alive && setScript(s), () => {});

    const off = api.jobs.onEvent((e: JobEvent) => {
      if (e.root !== root) return;
      switch (e.type) {
        case 'stage-start':
          patch(e.stage, { state: 'active', fraction: null });
          break;
        case 'stage-progress': {
          patch(e.stage, { state: 'active', fraction: e.fraction, detail: e.detail });
          const m = /line (\d+) of/.exec(e.detail ?? '');
          if (e.stage === 'voice' && m) setVoiceAt(Number(m[1]));
          break;
        }
        case 'stage-done':
          patch(e.stage, { state: 'done', fraction: 1 });
          if (e.stage === 'transcribe') void api.transcript.get(root).then((t) => alive && setHeard(t), () => {});
          break;
        case 'stopped-for-review':
          if (e.kind === 'script') nav.current({ name: 'review', root, tab: 'script' });
          else
            void api.transcript.get(root).then((t) => {
              if (!alive) return;
              if (t.lines.length === 0) setSilent(true);
              else nav.current({ name: 'review', root, tab: 'heard' });
            }, (err: Error) => alive && setError({ stage: 'transcribe', message: err.message }));
          break;
        case 'done':
          if (kind === 'process') void openByStatus().then((ok) => ok || nav.current({ name: 'home' }));
          else nav.current({ name: 'export', root });
          break;
        case 'error':
          setError({ stage: e.stage, message: e.message });
          patch(e.stage, { state: 'failed' });
          break;
        case 'cancelled':
          nav.current({ name: 'home' });
          break;
      }
    });

    void api.jobs.current().then(async (job) => {
      if (!alive) return;
      if (!job || job.root !== root) {
        // nothing is running: it may have failed before this screen opened, the app may have restarted, or it finished
        const ended = await api.jobs.last(root).catch(() => null);
        if (!alive) return;
        if (ended?.type === 'error') {
          setError({ stage: ended.stage, message: ended.message });
          return;
        }
        if (!(await openByStatus())) setIdle(true);
        return;
      }
      const order = STEPS[job.kind].map((s) => s.stage);
      const at = job.stage ? order.indexOf(job.stage) : -1;
      setCards(Object.fromEntries(order.map((s, i) => [s, { state: i < at ? 'done' : i === at ? 'active' : 'waiting', fraction: i === at ? job.fraction : null }])) as Cards);
      if (job.state === 'cancelling') setCancelling(true);
    }, () => {});
    return () => {
      alive = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, root, kind]);

  const retry = async () => {
    const failedAt = error;
    setError(null);
    setCards({});
    try {
      // a failed rewrite is retried as a rewrite: listening again would throw away nothing but would repeat the long step
      const failedStage = failedAt?.stage;
      await (kind === 'process'
        ? failedStage === 'rewrite'
          ? api.jobs.rewriteAgain(root)
          : api.jobs.process(root)
        : kind === 'make'
          ? api.jobs.makeClip(root)
          : api.jobs.rerender(root));
    } catch (e) {
      setError({ stage: steps[0].stage, message: e instanceof Error ? e.message : String(e) });
    }
  };
  const cancel = async () => {
    setCancelling(true);
    try {
      await api.jobs.cancel(root);
    } catch {
      setCancelling(false);
    }
  };

  const title = kind === 'process' ? 'Listening to your recording' : 'Making your clip';
  const intro =
    kind === 'process'
      ? 'Step 1 of 2. We turn what you said into a clean script. Then you check it.'
      : 'Step 2 of 2. Recording the narration, fitting the video to it, then adding zooms and rendering.';

  if (silent) {
    return (
      <div className="flex h-full flex-col">
        <Header title={name || 'Recording'} subtitle="Nothing to write" step={2} onBack={() => onNavigate({ name: 'home' })} />
        <div className="p-10">
          <Banner tone="warn" title="Nothing was spoken in this recording" action={<Button variant="primary" onClick={() => onNavigate({ name: 'record' })}>Record again</Button>}>
            We couldn’t hear any speech, so there is no script to write. Check your microphone and try again.
          </Banner>
        </div>
      </div>
    );
  }
  if (idle) {
    return (
      <div className="flex h-full flex-col">
        <Header title={name || 'Project'} step={stepFor({ name: 'job', root, kind })} onBack={() => onNavigate({ name: 'home' })} />
        <div className="p-10">
          <Banner title="Nothing is running for this project" action={<Button onClick={() => onNavigate({ name: 'home' })}>Back to projects</Button>}>
            It may have finished or been stopped. Open it again from the project list.
          </Banner>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <Header
        title={name || 'Project'}
        subtitle={kind === 'process' ? (duration !== null ? `${formatDuration(duration)} recorded` : undefined) : 'Script approved'}
        tone={kind === 'process' ? 'muted' : 'ok'}
        step={stepFor({ name: 'job', root, kind })}
        onBack={() => onNavigate({ name: 'home' })}
      />
      <div className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col p-10">
          <h1 className="text-3xl font-bold">{title}</h1>
          <p className="mt-2 text-sm text-muted">{intro}</p>
          {error && (
            <div className="mt-6">
              <Banner tone="error" title="This step failed" action={<span className="flex gap-2"><Button onClick={() => void retry()}>Try again</Button><Button onClick={() => onNavigate({ name: 'home' })}>Back to projects</Button></span>}>
                {error.message}
              </Banner>
            </div>
          )}
          <div className="mt-6 overflow-hidden rounded-xl border border-line bg-surface">
            {steps.map((s) => {
              const c = cards[s.stage];
              return <ProgressCard key={s.stage} title={s.title} detail={s.detail} state={c?.state ?? 'waiting'} fraction={c?.fraction} />;
            })}
            {kind === 'process' && <ProgressCard title="After you approve the script" detail="Narration voice · timing · zoom moments · final render" state="locked" statusText="" />}
          </div>
          <div className="mt-auto flex items-center justify-between pt-8">
            <p className="text-xs text-muted">Only the model this step needs is loaded. It unloads when the step finishes.</p>
            <Button disabled={cancelling} onClick={() => void cancel()}>{cancelling ? 'Cancelling…' : 'Cancel'}</Button>
          </div>
        </section>

        <aside className="w-[400px] shrink-0 overflow-auto border-l border-line bg-surface p-6">
          {kind === 'process' ? (
            <>
              <h2 className="text-lg font-semibold">Live transcript</h2>
              <p className="mb-4 mt-1 text-xs text-muted">Filler words are caught and will be removed.</p>
              {heard?.lines.map((line) => (
                <p key={line.id} className="mb-2 text-sm">
                  <span className="mr-3 font-mono text-xs text-muted">{formatDuration(line.startMs)}</span>
                  {line.words.map((w) => (
                    <span key={w.index} data-filler={FILLER.test(w.text) ? 'true' : 'false'} className={FILLER.test(w.text) ? 'mr-1 text-warn' : 'mr-1'}>{w.text}</span>
                  ))}
                </p>
              ))}
              {!heard && <p className="text-sm text-muted">What you said appears here when listening is done.</p>}
            </>
          ) : (
            <>
              <h2 className="text-lg font-semibold">Narration so far</h2>
              <ul className="mt-4 space-y-2">
                {script?.beats.map((b, i) => {
                  const state = i + 1 < voiceAt || cards.retime?.state === 'done' || cards.voice?.state === 'done' ? 'done' : i + 1 === voiceAt ? 'active' : 'waiting';
                  return (
                    <li key={b.id} data-state={state} className={`rounded-lg border px-4 py-3 text-sm ${state === 'active' ? 'border-accent bg-accent/10' : 'border-line'} ${state === 'waiting' ? 'text-muted' : ''}`}>
                      {state === 'done' && <span className="mr-2 text-ok">✓</span>}
                      {b.text}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
