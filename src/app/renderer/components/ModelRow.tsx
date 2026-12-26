import type { ModelInfo } from '../../api';
import { formatBytes } from '../format';
import { Button } from './Button';

export type LiveState = { kind: 'queued' } | { kind: 'downloading' | 'paused'; done: number; total: number; perSecond?: number } | { kind: 'error'; message: string };

const CHIP: Record<string, string> = {
  ready: 'bg-ok/15 text-ok',
  queued: 'bg-raised text-muted',
  missing: 'bg-raised text-muted',
  partial: 'bg-warn/15 text-warn',
  paused: 'bg-warn/15 text-warn',
  error: 'bg-rec/15 text-rec',
  downloading: 'bg-accent/15 text-accent',
};

export function ModelRow({ model, live, canDelete, onDownload, onPause, onDelete }: {
  model: ModelInfo;
  live?: LiveState;
  canDelete: boolean;
  onDownload: () => void;
  onPause: () => void;
  onDelete: () => void;
}) {
  const state = live?.kind ?? model.state;
  const progress = live && (live.kind === 'downloading' || live.kind === 'paused') ? live : null;
  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : null;
  const eta = progress?.perSecond && progress.perSecond > 0 ? Math.max(1, Math.round((progress.total - progress.done) / progress.perSecond / 60)) : null;
  const label = { ready: 'Ready', queued: 'Queued', missing: 'Not downloaded', partial: 'Partly downloaded', paused: 'Paused', error: 'Failed', downloading: pct === null ? 'Starting…' : `${pct}%` }[state];

  return (
    <div data-model data-state={state} className={`rounded-xl border bg-surface p-4 ${state === 'downloading' ? 'border-accent' : 'border-line'}`}>
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-semibold">{model.name}</p>
          <p className="text-xs text-muted">{`${model.purpose} · ${formatBytes(model.sizeBytes)} · ${model.license}`}</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <span className={`rounded-full px-3 py-1 text-xs font-semibold ${CHIP[state]}`}>{label}</span>
          {(state === 'missing') && <Button variant="primary" onClick={onDownload}>Download</Button>}
          {(state === 'partial' || state === 'paused') && <Button variant="primary" onClick={onDownload}>Resume</Button>}
          {state === 'downloading' && <Button onClick={onPause}>Pause</Button>}
          {state === 'error' && <Button variant="primary" onClick={onDownload}>Try again</Button>}
          {canDelete && (state === 'ready' || state === 'partial') && <Button onClick={onDelete}>Delete</Button>}
        </div>
      </div>
      {progress && (
        <>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-raised" role="progressbar" aria-valuenow={pct ?? undefined}>
            <div className="h-full rounded-full bg-gradient-to-r from-cyan to-accent" style={{ width: `${pct ?? 0}%` }} />
          </div>
          <p className="mt-2 text-xs text-muted">
            {`${formatBytes(progress.done)} of ${formatBytes(progress.total)}`}
            {progress.perSecond ? ` · ${(progress.perSecond / 1024 ** 2).toFixed(1)} MB/s` : ''}
            {eta ? ` · about ${eta} min left` : ''}
          </p>
        </>
      )}
      {live?.kind === 'error' && <p role="alert" className="mt-2 text-xs text-rec">{live.message}</p>}
    </div>
  );
}
