import type { RecEvent, ZoomKeyframe, ZoomPlan, ZoomStrength } from '../project/types';

export interface ZoomOptions {
  minScale: number;
  maxScale: number;
  boxWidthFraction: number;
  fallbackScale: number;
  mergeWindowMs: number;
  holdMs: number;
  leadMs: number;
  panMs: number;
  outMs: number;
  crossfadeMs: number;
}

export const DEFAULT_ZOOM: ZoomOptions = {
  minScale: 1.3,
  maxScale: 2.5,
  boxWidthFraction: 0.35,
  fallbackScale: 1.6,
  mergeWindowMs: 2000,
  holdMs: 1500,
  leadMs: 400,
  panMs: 300,
  outMs: 500,
  crossfadeMs: 250,
};

/** The three zoom strengths offered to the user (Balanced is the defaults above). */
export const ZOOM_PRESETS: Record<ZoomStrength, Partial<ZoomOptions>> = {
  subtle: { maxScale: 1.8, holdMs: 1000 },
  balanced: {},
  punchy: { maxScale: 3.0, holdMs: 2000, fallbackScale: 2.0 },
};

type Viewport = { width: number; height: number };
interface Target {
  t: number;
  scale: number;
  cx: number;
  cy: number;
  /** For typing: when the session ends, so the zoom is held that long. */
  until?: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

export function easeInOutCubic(p: number): number {
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
}

function targetOf(ev: RecEvent, vp: Viewport, o: ZoomOptions, sorted: RecEvent[]): Target | null {
  let scale: number;
  let cx: number;
  let cy: number;
  if (ev.type === 'click' || ev.type === 'type-start') {
    if (ev.box) {
      scale = clamp((o.boxWidthFraction * vp.width) / ev.box.w, o.minScale, o.maxScale);
      scale = Math.max(o.minScale, Math.min(scale, (0.5 * vp.height) / ev.box.h));
      cx = ev.box.x + ev.box.w / 2;
      cy = ev.box.y + ev.box.h / 2;
    } else if (ev.type === 'click') {
      scale = o.fallbackScale;
      cx = ev.x;
      cy = ev.y;
    } else {
      return null;
    }
  } else {
    return null;
  }
  const halfW = vp.width / (2 * scale);
  const halfH = vp.height / (2 * scale);
  const target: Target = {
    t: ev.t,
    scale,
    cx: clamp(cx, halfW, vp.width - halfW),
    cy: clamp(cy, halfH, vp.height - halfH),
  };
  if (ev.type === 'type-start') {
    const end = sorted.find((e) => e.type === 'type-end' && e.t >= ev.t);
    if (end) target.until = end.t;
  }
  return target;
}

export function planZoom(events: RecEvent[], viewport: Viewport, opts: Partial<ZoomOptions> = {}): ZoomPlan {
  const o = { ...DEFAULT_ZOOM, ...opts };
  const center = { cx: viewport.width / 2, cy: viewport.height / 2 };
  const keyframes: ZoomKeyframe[] = [];
  const crossfades: ZoomPlan['crossfades'] = [];
  let group: Target[] = [];

  const closeGroup = (limit: number, navT?: number) => {
    if (group.length === 0) return;
    const first = group[0];
    const last = group[group.length - 1];
    const lastEnd = Math.max(...group.map((g) => g.until ?? g.t));
    keyframes.push({ t: first.t - o.leadMs, scale: 1, ...center });
    keyframes.push({ t: first.t, scale: first.scale, cx: first.cx, cy: first.cy });
    for (let i = 1; i < group.length; i++) {
      const prev = group[i - 1];
      const cur = group[i];
      const panT = Math.max(prev.t, cur.t - o.panMs);
      if (panT > prev.t) keyframes.push({ t: panT, scale: prev.scale, cx: prev.cx, cy: prev.cy });
      keyframes.push({ ...cur });
    }
    const naturalClose = lastEnd + o.holdMs + o.outMs;
    let closeT: number;
    let holdT: number;
    if (navT !== undefined && navT < naturalClose) {
      // a page change is coming: stay zoomed through it and pull back while the cross-fade plays
      holdT = Math.max(last.t, navT);
      closeT = holdT + o.crossfadeMs;
    } else {
      closeT = Math.min(naturalClose, limit);
      holdT = Math.max(lastEnd, closeT - o.outMs);
    }
    if (holdT > last.t) keyframes.push({ t: holdT, scale: last.scale, cx: last.cx, cy: last.cy });
    keyframes.push({ t: closeT, scale: 1, ...center });
    group = [];
  };

  const sorted = [...events].sort((a, b) => a.t - b.t);
  for (const ev of sorted) {
    if (ev.type === 'navigate') {
      closeGroup(Infinity, ev.t);
      crossfades.push({ t: ev.t, durationMs: o.crossfadeMs });
      continue;
    }
    const target = targetOf(ev, viewport, o, sorted);
    if (!target) continue;
    const prev = group[group.length - 1];
    if (prev && target.t - (prev.until ?? prev.t) <= o.mergeWindowMs) {
      group.push(target);
    } else {
      closeGroup(target.t - o.leadMs);
      group = [target];
    }
  }
  closeGroup(Infinity);

  keyframes.forEach((k) => (k.t = Math.max(0, k.t)));
  for (let i = 1; i < keyframes.length; i++) {
    if (keyframes[i].t <= keyframes[i - 1].t) keyframes[i].t = keyframes[i - 1].t + 1;
  }
  return { keyframes, crossfades };
}

export function zoomAt(
  plan: ZoomPlan,
  tMs: number,
  viewport: Viewport,
): { scale: number; cx: number; cy: number } {
  const identity = { scale: 1, cx: viewport.width / 2, cy: viewport.height / 2 };
  const kfs = plan.keyframes;
  if (kfs.length === 0 || tMs < kfs[0].t || tMs > kfs[kfs.length - 1].t) return identity;
  if (tMs === kfs[kfs.length - 1].t) {
    const k = kfs[kfs.length - 1];
    return { scale: k.scale, cx: k.cx, cy: k.cy };
  }
  let lo = 0;
  let hi = kfs.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (kfs[mid].t <= tMs) lo = mid;
    else hi = mid;
  }
  const a = kfs[lo];
  const b = kfs[hi];
  const p = (tMs - a.t) / (b.t - a.t);
  const e = plan.interp === 'linear' ? p : easeInOutCubic(p);
  return {
    scale: a.scale + (b.scale - a.scale) * e,
    cx: a.cx + (b.cx - a.cx) * e,
    cy: a.cy + (b.cy - a.cy) * e,
  };
}
