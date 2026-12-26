import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RecorderStatus } from '../../api';
import { useApi } from '../apiContext';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { Header } from '../components/Header';
import type { Route } from '../router';

const clock = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const EMPTY: RecorderStatus = { running: false, elapsedMs: 0, counts: { clicks: 0, typing: 0, pages: 0 }, viewport: { width: 0, height: 0 }, recent: [], notice: null };

export function Record({ onNavigate, pollMs = 500 }: { onNavigate: (r: Route) => void; pollMs?: number }) {
  const api = useApi();
  const area = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<RecorderStatus>(EMPTY);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [pageUrl, setPageUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false); // stop was pressed: the video is still being assembled
  const [problem, setProblem] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // the recording browser is a native view laid over this rectangle; tell main where it is, and hide it when we leave
  useLayoutEffect(() => {
    const send = () => {
      const r = area.current?.getBoundingClientRect();
      if (r) void api.record.setViewBounds({ x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) });
    };
    send();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(send) : null;
    if (area.current) ro?.observe(area.current);
    window.addEventListener('resize', send);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', send);
      void api.record.setViewBounds(null);
    };
  }, [api]);

  useEffect(() => {
    let alive = true;
    const poll = () => void api.record.status().then((s) => alive && setStatus(s), () => {});
    poll();
    const id = setInterval(poll, pollMs);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [api, pollMs]);

  const refresh = () => api.record.status().then(setStatus, () => {});
  const fail = (e: unknown) => setProblem(e instanceof Error ? e.message : String(e));

  const start = async () => {
    setBusy(true);
    setProblem(null);
    setLoadError(null);
    try {
      const res = await api.record.start({ name: name.trim(), url: address.trim() });
      setLoadError(res.loadError);
      await refresh();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    setSaving(true);
    setProblem(null);
    try {
      const { root } = await api.record.stop();
      await api.jobs.process(root);
      onNavigate({ name: 'job', root, kind: 'process' });
    } catch (e) {
      fail(e);
      setBusy(false);
      setSaving(false);
    }
  };

  const discard = async () => {
    if (!window.confirm('Discard this recording?')) return;
    setBusy(true);
    try {
      await api.record.discard();
      onNavigate({ name: 'home' });
    } catch (e) {
      fail(e);
      setBusy(false);
    }
  };

  const recording = status.running || saving;
  const notice = problem ?? null;

  return (
    <div className="flex h-full flex-col bg-bg">
      <Header
        title={recording ? (name.trim() || 'New recording') : 'New recording'}
        subtitle={recording ? 'Recording' : 'Set up your recording'}
        step={1}
        onBack={() => (recording ? void discard() : onNavigate({ name: 'home' }))}
      />
      <div className="flex min-h-0 flex-1">
        <section className="flex min-w-0 flex-1 flex-col gap-3 p-6">
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (pageUrl.trim()) void api.record.go(pageUrl.trim()).catch(fail);
            }}
          >
            <Button type="button" aria-label="Back" onClick={() => void api.record.back().catch(fail)} className="!px-3">←</Button>
            <Button type="button" aria-label="Forward" onClick={() => void api.record.forward().catch(fail)} className="!px-3">→</Button>
            <Button type="button" aria-label="Reload" onClick={() => void api.record.reload().catch(fail)} className="!px-3">⟳</Button>
            <input
              aria-label="Page address"
              value={pageUrl}
              onChange={(e) => setPageUrl(e.target.value)}
              placeholder="Type an address and press Enter"
              className="h-9 flex-1 rounded-lg border border-line bg-surface px-3 text-sm outline-none focus:border-accent"
            />
            <span className="rounded-md bg-raised px-3 py-1.5 font-mono text-xs text-muted">
              {status.viewport.width} × {status.viewport.height}
            </span>
          </form>
          <div ref={area} className="min-h-0 flex-1 rounded-xl border border-line bg-surface" />
        </section>

        <aside className="flex w-[320px] shrink-0 flex-col gap-4 border-l border-line bg-surface p-6">
          {recording ? (
            <>
              <p className="flex items-center gap-2 text-sm font-semibold text-rec"><span className="h-2 w-2 rounded-full bg-rec" />{saving ? 'Saving your recording…' : 'Recording'}</p>
              <p className="font-mono text-5xl font-semibold tracking-wide">{clock(status.elapsedMs)}</p>
              <p className="text-sm text-muted">Talk as you normally would. Fillers and mistakes are fine — we’ll clean them up.</p>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">Captured so far</p>
              <div className="grid grid-cols-3 gap-2">
                {([['Clicks', status.counts.clicks], ['Typing', status.counts.typing], ['Pages', status.counts.pages]] as const).map(([label, n]) => (
                  <div key={label} className="rounded-lg bg-raised p-3">
                    <p className="text-2xl font-semibold">{n}</p>
                    <p className="text-xs text-muted">{label}</p>
                  </div>
                ))}
              </div>
              <ul className="space-y-1 text-xs text-muted">
                {status.recent.map((m, i) => (
                  <li key={`${m.t}-${i}`}><span className="mr-2 font-mono">{clock(m.t)}</span>{m.text}</li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <h2 className="text-lg font-semibold">New recording</h2>
              <label className="flex flex-col gap-1 text-xs text-muted">
                Project name
                <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Add a customer — walkthrough" className="h-9 rounded-lg border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-accent" />
              </label>
              <label className="flex flex-col gap-1 text-xs text-muted">
                Address
                <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="app.example.com" className="h-9 rounded-lg border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-accent" />
              </label>
              <p className="text-xs text-muted">Sites like Google sign-in refuse embedded browsers. Log in once and the browser remembers you.</p>
            </>
          )}

          {(notice || loadError || status.notice) && (
            <div className="flex flex-col gap-2">
              {notice && <Banner tone="warn" title="Couldn’t continue">{notice}</Banner>}
              {loadError && <Banner tone="warn">{loadError}</Banner>}
              {status.notice && <Banner>{status.notice}</Banner>}
            </div>
          )}

          <div className="mt-auto flex flex-col gap-2">
            {recording ? (
              <>
                <Button variant="danger" disabled={busy} onClick={() => void stop()}>Stop &amp; create clip</Button>
                <Button disabled={busy} onClick={() => void discard()}>Discard recording</Button>
              </>
            ) : (
              <Button variant="primary" disabled={busy} onClick={() => void start()}>Start recording</Button>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
