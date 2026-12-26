import type { Preview } from '../../api';

/** Narration lines, zoom moments and page changes laid out along the clip's time. */
export function Timeline({ preview, positionMs, onSeek }: { preview: Preview; positionMs: number; onSeek: (ms: number) => void }) {
  const pct = (ms: number) => `${(ms * 100) / preview.durationMs}%`;
  const Row = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div className="flex h-12 items-center">
      <span className="w-28 shrink-0 text-xs text-muted">{label}</span>
      <div className="relative h-8 flex-1">{children}</div>
    </div>
  );
  return (
    <div className="relative rounded-xl border border-line bg-surface p-4">
      <Row label="Narration">
        {preview.lines.map((l) => (
          <button
            key={l.id}
            aria-label={`Line ${l.id + 1}`}
            onClick={() => onSeek(l.startMs)}
            style={{ left: pct(l.startMs), width: `${((l.endMs - l.startMs) * 100) / preview.durationMs}%` }}
            className="absolute h-8 overflow-hidden rounded-md border border-accent/40 bg-accent/15 px-2 text-left text-xs"
          >
            {`Line ${l.id + 1}`}
          </button>
        ))}
      </Row>
      <Row label="Zoom moments">
        {preview.zooms.map((z) => (
          <button key={z.t} data-zoom onClick={() => onSeek(z.t)} style={{ left: pct(z.t) }} className="absolute h-7 rounded-md border border-cyan/50 bg-cyan/10 px-2 text-xs text-cyan">
            <span>{`${z.scale.toFixed(1)}×`}</span>
          </button>
        ))}
      </Row>
      <Row label="Page changes">
        {preview.crossfades.map((c) => (
          <div key={c.t} data-crossfade style={{ left: pct(c.t) }} className="absolute flex h-8 items-center gap-1 border-l-2 border-ink pl-1">
            <span className="text-xs text-muted">cross-fade</span>
          </div>
        ))}
      </Row>
      <div className="pointer-events-none absolute bottom-4 top-4 w-px bg-accent" style={{ left: `calc(7rem + 1rem + (100% - 9rem - 1rem) * ${positionMs / preview.durationMs})` }} />
    </div>
  );
}
