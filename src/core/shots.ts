import type { Box, RecEvent, ZoomPlan } from '../project/types';

export interface ShotOptions {
  minScale: number;
  maxScale: number;
  boxWidthFraction: number;
  fallbackScale: number;
  mergeWindowMs: number;
  holdMs: number;
  crossfadeMs: number;
  /** How long the cursor must rest before the camera goes to look at it. */
  dwellMs: number;
  hoverScale: number;
}

/** One thing the camera looks at: it arrives by `start`, and lets go at `end`. */
export interface Shot {
  start: number;
  end: number;
  scale: number;
  cx: number;
  cy: number;
  /** The element being looked at, for the spotlight; null when there is no real element (a hover, a click with no box). */
  rect: Box | null;
}

type Viewport = { width: number; height: number };

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const REST_RADIUS = 14;
const HOVER_DELAY_MS = 300;
const ARRIVE_MS = 600;
const HOVER_MAX_MS = 2500;

function centred(vp: Viewport, scale: number, cx: number, cy: number) {
  const halfW = vp.width / (2 * scale);
  const halfH = vp.height / (2 * scale);
  return { cx: clamp(cx, halfW, vp.width - halfW), cy: clamp(cy, halfH, vp.height - halfH) };
}

interface Target extends Shot {
  /** For typing: when the typing ends. */
  until?: number;
}

function targetOf(ev: RecEvent, vp: Viewport, o: ShotOptions, sorted: RecEvent[]): Target | null {
  if (ev.type !== 'click' && ev.type !== 'type-start') return null;
  let scale: number;
  let rect: Box | null;
  let focus: { x: number; y: number; w: number; h: number };
  if (ev.box) {
    scale = clamp((o.boxWidthFraction * vp.width) / ev.box.w, o.minScale, o.maxScale);
    scale = Math.max(o.minScale, Math.min(scale, (0.5 * vp.height) / ev.box.h));
    rect = ev.box;
    focus = ev.box;
  } else if (ev.type === 'click') {
    scale = o.fallbackScale;
    rect = null;
    focus = { x: ev.x, y: ev.y, w: 0, h: 0 };
  } else {
    return null;
  }
  const c = centred(vp, scale, focus.x + focus.w / 2, focus.y + focus.h / 2);
  const target: Target = { start: ev.t, end: ev.t, scale, ...c, rect };
  if (ev.type === 'type-start') {
    const end = sorted.find((e) => e.type === 'type-end' && e.t >= ev.t);
    if (end) target.until = end.t;
  }
  return target;
}

/** A cursor that rests (stays within a few pixels, then nothing happens for `dwellMs`) is the presenter pointing at something. */
function hoverShots(sorted: RecEvent[], vp: Viewport, o: ShotOptions): Target[] {
  const pts = sorted.filter((e): e is Extract<RecEvent, { type: 'move' | 'click' }> => e.type === 'move' || e.type === 'click');
  const out: Target[] = [];
  let consumed = -1;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (a.type !== 'move' || i <= consumed) continue;
    const prev = pts[i - 1];
    if (!prev || a.t - prev.t > ARRIVE_MS) continue; // the cursor has to have been moving to get here
    let j = i;
    while (j + 1 < pts.length && pts[j + 1].type === 'move' && Math.hypot(pts[j + 1].x - a.x, pts[j + 1].y - a.y) <= REST_RADIUS) j++;
    consumed = j;
    const next = pts[j + 1];
    if (!next || next.t - a.t < o.dwellMs) continue;
    if (next.type === 'click' && Math.hypot(next.x - a.x, next.y - a.y) <= 40) continue;
    const start = a.t + HOVER_DELAY_MS;
    const end = Math.min(next.t, start + HOVER_MAX_MS);
    const c = centred(vp, o.hoverScale, a.x, a.y);
    out.push({ start, end, scale: o.hoverScale, ...c, rect: null, until: end });
  }
  return out;
}

export function planShots(events: RecEvent[], viewport: Viewport, o: ShotOptions): { shots: Shot[]; crossfades: ZoomPlan['crossfades'] } {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const crossfades: ZoomPlan['crossfades'] = [];
  const targets: Target[] = [];
  for (const ev of sorted) {
    if (ev.type === 'navigate') {
      crossfades.push({ t: ev.t, durationMs: o.crossfadeMs });
      continue;
    }
    const t = targetOf(ev, viewport, o, sorted);
    if (t) targets.push(t);
  }
  for (const t of targets) t.end = (t.until ?? t.start) + o.holdMs;

  // a hover that overlaps something clicked or typed is already covered
  const busy = (s: Shot) => targets.some((t) => s.start < t.end && t.start < s.end);
  const all: Target[] = [...targets, ...hoverShots(sorted, viewport, o).filter((h) => !busy(h))].sort((a, b) => a.start - b.start);

  // close together: stay zoomed and pan instead of letting go in between
  for (let i = 0; i + 1 < all.length; i++) {
    const cur = all[i];
    const next = all[i + 1];
    const quiet = next.start - (cur.until ?? cur.start);
    if (quiet <= o.mergeWindowMs) cur.end = next.start;
    else cur.end = Math.min(cur.end, next.start);
  }
  for (const nav of crossfades) {
    const active = all.find((s) => s.start <= nav.t && nav.t < s.end);
    if (active) active.end = Math.min(active.end, nav.t + nav.durationMs);
  }
  return { shots: all.map(({ until: _until, ...s }) => s), crossfades };
}
