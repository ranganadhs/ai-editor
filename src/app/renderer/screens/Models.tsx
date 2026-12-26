import { useCallback, useEffect, useRef, useState } from 'react';
import type { ModelEvent, ModelId, ModelInfo } from '../../api';
import { useApi } from '../apiContext';
import { Button } from '../components/Button';
import { ModelRow, type LiveState } from '../components/ModelRow';
import { StateView } from '../components/StateView';
import { formatBytes } from '../format';
import { useAsync } from '../hooks/useAsync';
import type { Route } from '../router';

const dropQueued = (l: Partial<Record<ModelId, LiveState>>) =>
  Object.fromEntries(Object.entries(l).filter(([, v]) => v?.kind !== 'queued')) as Partial<Record<ModelId, LiveState>>;

export function Models({ mode, onNavigate }: { mode: 'firstrun' | 'manage'; onNavigate: (r: Route) => void }) {
  const api = useApi();
  const loaded = useAsync(async () => ({ models: await api.models.status(), tools: await api.system.check() }), [api]);
  const [live, setLive] = useState<Partial<Record<ModelId, LiveState>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const queue = useRef<ModelId[]>([]);
  const timing = useRef<Partial<Record<ModelId, { at: number; done: number }>>>({});
  const reload = loaded.state === 'ready' ? loaded.reload : loaded.state === 'error' ? loaded.retry : undefined;
  const reloadRef = useRef(reload);
  reloadRef.current = reload;

  const start = useCallback(
    (id: ModelId, size = 0) => {
      setProblem(null);
      timing.current[id] = { at: Date.now(), done: 0 };
      setLive((l) => ({ ...l, [id]: { kind: 'downloading', done: 0, total: size } }));
      api.models.download(id).catch((e: Error) => {
        queue.current = [];
        setLive((l) => ({ ...dropQueued(l), [id]: { kind: 'error', message: e.message } }));
      });
    },
    [api],
  );

  useEffect(() => {
    return api.models.onProgress((e: ModelEvent) => {
      if (e.type === 'model-progress') {
        const t = timing.current[e.id];
        const secs = t ? (Date.now() - t.at) / 1000 : 0;
        const perSecond = t && secs > 1 ? (e.done - t.done) / secs : undefined;
        setLive((l) => ({ ...l, [e.id]: { kind: 'downloading', done: e.done, total: e.total, perSecond } }));
      } else if (e.type === 'model-done') {
        setLive((l) => {
          const { [e.id]: _gone, ...rest } = l;
          return rest;
        });
        reloadRef.current?.();
        const next = queue.current.shift();
        if (next) start(next);
      } else if (e.type === 'model-paused') {
        queue.current = [];
        setLive((l) => ({ ...dropQueued(l), [e.id]: { ...(l[e.id] && 'done' in l[e.id]! ? (l[e.id] as { done: number; total: number }) : { done: 0, total: 0 }), kind: 'paused' } }));
      } else {
        queue.current = [];
        setLive((l) => ({ ...dropQueued(l), [e.id]: { kind: 'error', message: e.message } }));
      }
    });
  }, [api, start]);

  const downloading = Object.values(live).some((l) => l?.kind === 'downloading');

  return (
    <div className={mode === 'firstrun' ? 'flex h-full flex-col items-center overflow-auto bg-gradient-to-b from-accent/10 to-transparent px-6 py-16' : 'flex-1 overflow-auto p-10'}>
      <div className={mode === 'firstrun' ? 'w-full max-w-[640px]' : 'w-full max-w-[820px]'}>
        <header className={mode === 'firstrun' ? 'mb-8 text-center' : 'mb-8'}>
          <h1 className="text-3xl font-bold">{mode === 'firstrun' ? 'Set up your local models' : 'Models'}</h1>
          <p className="mt-2 text-sm text-muted">
            {mode === 'firstrun' ? 'AI Editor runs entirely on this Mac. Nothing you record is uploaded.' : 'The models AI Editor uses. They load only while a job runs, then unload.'}
          </p>
        </header>
        <StateView state={loaded}>
          {({ models, tools }) => {
            const todo = models.filter((m: ModelInfo) => m.state !== 'ready');
            const remaining = todo.reduce((n: number, m: ModelInfo) => n + (m.sizeBytes - m.bytesOnDisk), 0);
            const allReady = todo.length === 0 && tools.every((t) => t.ok);
            const missingTools = tools.filter((t) => !t.ok);
            return (
              <>
                <div className="flex flex-col gap-3">
                  {models.map((m: ModelInfo) => (
                    <ModelRow
                      key={m.id}
                      model={m}
                      live={live[m.id]}
                      canDelete={mode === 'manage'}
                      onDownload={() => start(m.id, m.sizeBytes)}
                      onPause={() => void api.models.pause(m.id)}
                      onDelete={() => {
                        if (!window.confirm(`Delete ${m.name}? You can download it again later.`)) return;
                        setProblem(null);
                        api.models.remove(m.id).then(() => reload?.(), (e: Error) => setProblem(e.message));
                      }}
                    />
                  ))}
                </div>
                {problem && <p role="alert" className="mt-3 text-sm text-rec">{problem}</p>}

                {missingTools.length > 0 && (
                  <section className="mt-6 rounded-xl border border-warn/40 bg-warn/5 p-4">
                    <h2 className="mb-1 text-sm font-semibold">Also needed on this Mac</h2>
                    <p className="mb-3 text-xs text-muted">These programs are not downloaded by the app. Run each command in Terminal, then reopen this page.</p>
                    {missingTools.map((t) => (
                      <div key={t.id} className="mb-2 flex items-center justify-between gap-3 rounded-lg bg-bg px-3 py-2">
                        <div className="min-w-0">
                          <p className="text-xs text-muted">{t.name}</p>
                          <code className="block truncate text-sm">{t.fix}</code>
                        </div>
                        <Button aria-label={`Copy ${t.fix}`} onClick={() => void navigator.clipboard.writeText(t.fix)}>Copy</Button>
                      </div>
                    ))}
                    <Button onClick={() => reload?.()}>Check again</Button>
                  </section>
                )}

                <div className="mt-6 flex items-center justify-between gap-4">
                  <p className="text-xs text-muted">{todo.length === 0 ? 'Everything is downloaded.' : `Needs ${formatBytes(remaining)} more · models load only while a job runs`}</p>
                  <div className="flex gap-3">
                    {downloading ? (
                      <Button onClick={() => Object.entries(live).forEach(([id, l]) => l?.kind === 'downloading' && void api.models.pause(id as ModelId))}>Pause downloads</Button>
                    ) : (
                      todo.length > 0 && (
                        <Button
                          onClick={() => {
                            const ids = todo.map((m: ModelInfo) => m.id);
                            queue.current = ids.slice(1);
                            setLive((l) => ({ ...l, ...Object.fromEntries(ids.slice(1).map((id: ModelId) => [id, { kind: 'queued' }])) }));
                            start(ids[0], models.find((m: ModelInfo) => m.id === ids[0])?.sizeBytes);
                          }}
                        >
                          Download all
                        </Button>
                      )
                    )}
                    {mode === 'firstrun' && (
                      <>
                        <Button variant="ghost" onClick={() => onNavigate({ name: 'home' })}>Skip for now</Button>
                        <Button variant="primary" disabled={!allReady} onClick={() => onNavigate({ name: 'home' })}>Continue →</Button>
                      </>
                    )}
                  </div>
                </div>
              </>
            );
          }}
        </StateView>
      </div>
    </div>
  );
}
