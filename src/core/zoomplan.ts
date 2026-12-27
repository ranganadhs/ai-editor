import type { RecEvent, ZoomPlan, ZoomStrength } from '../project/types';
import { solveCamera } from './camera';
import { planShots, type ShotOptions } from './shots';

export interface ZoomOptions extends ShotOptions {
  /** The camera starts moving this long before the thing it looks at; by default long enough to arrive (about 2.4 spring time constants). */
  leadMs?: number;
  /** How quickly the camera settles: the time constant of its spring. */
  smoothMs: number;
}

export const DEFAULT_ZOOM: ZoomOptions = {
  minScale: 1.3,
  maxScale: 2.5,
  boxWidthFraction: 0.35,
  fallbackScale: 1.6,
  mergeWindowMs: 2000,
  holdMs: 1500,
  crossfadeMs: 250,
  dwellMs: 700,
  hoverScale: 1.5,
  smoothMs: 300,
};

/** The three zoom strengths offered to the user (Balanced is the defaults above). */
export const ZOOM_PRESETS: Record<ZoomStrength, Partial<ZoomOptions>> = {
  subtle: { maxScale: 1.8, holdMs: 1000, hoverScale: 1.3, smoothMs: 400 },
  balanced: {},
  punchy: { maxScale: 3.0, holdMs: 2000, fallbackScale: 2.0, hoverScale: 1.7, smoothMs: 230 },
};

type Viewport = { width: number; height: number };

export function easeInOutCubic(p: number): number {
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2;
}

/** Turns what happened in the recording into where the camera looks, frame by frame. */
export function planZoom(events: RecEvent[], viewport: Viewport, opts: Partial<ZoomOptions> = {}, fps = 30): ZoomPlan {
  const o = { ...DEFAULT_ZOOM, ...opts };
  const { shots, crossfades } = planShots(events, viewport, o);
  const keyframes = solveCamera(shots, viewport, { fps, leadMs: o.leadMs ?? Math.round(2.4 * o.smoothMs), smoothMs: o.smoothMs });
  return {
    keyframes,
    crossfades,
    interp: 'linear',
    shots: shots.map((s) => ({ t0: s.start, t1: s.end, rect: s.rect })),
  };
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
