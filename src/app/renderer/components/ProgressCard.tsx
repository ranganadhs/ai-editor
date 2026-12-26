import type { ReactNode } from 'react';

export type CardState = 'waiting' | 'active' | 'done' | 'locked' | 'failed';

/** One row of a stage list: title, what it does, and its progress. */
export function ProgressCard({ title, detail, state, fraction, statusText }: { title: string; detail: ReactNode; state: CardState; fraction?: number | null; statusText?: string }) {
  const icon = { done: '✓', active: '◌', waiting: '○', locked: '🔒', failed: '!' }[state];
  const pct = fraction == null ? null : Math.round(fraction * 100);
  return (
    <div data-state={state} className={`border-b border-line px-5 py-4 last:border-b-0 ${state === 'locked' ? 'opacity-50' : ''}`}>
      <div className="flex items-center gap-4">
        <span className={`flex h-9 w-9 items-center justify-center rounded-full text-sm ${state === 'done' ? 'bg-ok/20 text-ok' : state === 'active' ? 'bg-accent/20 text-accent' : state === 'failed' ? 'bg-rec/20 text-rec' : 'bg-raised text-muted'}`}>{icon}</span>
        <div className="flex-1">
          <p className="text-sm font-semibold">{title}</p>
          <p className="text-xs text-muted">{detail}</p>
        </div>
        <span className="font-mono text-sm text-accent">{state === 'active' && pct !== null ? `${pct}%` : (statusText ?? (state === 'waiting' ? 'Waiting' : ''))}</span>
      </div>
      {state === 'active' && (
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuenow={pct ?? undefined}>
          <div className={`h-full rounded-full bg-gradient-to-r from-cyan to-accent ${pct === null ? 'w-1/3 animate-pulse' : ''}`} style={pct === null ? undefined : { width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}
