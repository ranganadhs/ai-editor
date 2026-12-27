import type { RecEvent } from '../project/types';

interface Path {
  pts: { t: number; x: number; y: number }[];
  clicks: number[];
}

const cache = new WeakMap<RecEvent[], Path>();

function pathOf(events: RecEvent[]): Path {
  let path = cache.get(events);
  if (!path) {
    const pts: Path['pts'] = [];
    const clicks: number[] = [];
    for (const e of events) {
      if (e.type === 'move' || e.type === 'click') pts.push({ t: e.t, x: e.x, y: e.y });
      if (e.type === 'click') clicks.push(e.t);
    }
    pts.sort((a, b) => a.t - b.t);
    path = { pts, clicks: clicks.sort((a, b) => a - b) };
    cache.set(events, path);
  }
  return path;
}

/** Straight-line position between the recorded samples; held before the first and after the last. */
function rawAt(pts: Path['pts'], t: number): { x: number; y: number } {
  if (t <= pts[0].t) return { x: pts[0].x, y: pts[0].y };
  const last = pts[pts.length - 1];
  if (t >= last.t) return { x: last.x, y: last.y };
  let lo = 0;
  let hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = pts[lo];
  const b = pts[hi];
  const p = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
  return { x: a.x + (b.x - a.x) * p, y: a.y + (b.y - a.y) * p };
}

export const SMOOTH_MS = 100;
const TAPS = 8;

/**
 * Where the cursor is at `t` (ms): the recorded path averaged over a short window so hand jitter
 * disappears. The window narrows to nothing at a click, so the cursor sits exactly on what was clicked.
 */
export function cursorAtSmooth(events: RecEvent[], t: number): { x: number; y: number } | null {
  const { pts, clicks } = pathOf(events);
  if (pts.length === 0 || t < pts[0].t) return null;
  let nearest = Infinity;
  for (const c of clicks) nearest = Math.min(nearest, Math.abs(c - t));
  const w = Math.min(SMOOTH_MS, nearest);
  if (w === 0) return rawAt(pts, t);
  let sx = 0;
  let sy = 0;
  let sum = 0;
  for (let i = -TAPS; i <= TAPS; i++) {
    const weight = TAPS + 1 - Math.abs(i);
    const p = rawAt(pts, t + (i / TAPS) * w);
    sx += p.x * weight;
    sy += p.y * weight;
    sum += weight;
  }
  return { x: sx / sum, y: sy / sum };
}

export const PRESS_DOWN_MS = 80;
export const PRESS_UP_MS = 240;
export const PRESS_DEPTH = 0.8;

/** Cursor size factor: dips when a click lands and recovers, 1 otherwise. */
export function pressAt(events: RecEvent[], t: number): number {
  let press = 1;
  for (const c of pathOf(events).clicks) {
    const dt = t - c;
    if (dt <= 0 || dt >= PRESS_UP_MS) continue;
    const v =
      dt <= PRESS_DOWN_MS
        ? 1 - (1 - PRESS_DEPTH) * (dt / PRESS_DOWN_MS)
        : PRESS_DEPTH + (1 - PRESS_DEPTH) * ((dt - PRESS_DOWN_MS) / (PRESS_UP_MS - PRESS_DOWN_MS));
    press = Math.min(press, v);
  }
  return press;
}
