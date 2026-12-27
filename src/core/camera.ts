import type { ZoomKeyframe } from '../project/types';
import type { Shot } from './shots';

export interface CameraOptions {
  fps: number;
  /** The camera starts moving this long before a shot's start so it has arrived when the action happens. */
  leadMs: number;
  /** Time constant of the spring: smaller is snappier. */
  smoothMs: number;
}

type Viewport = { width: number; height: number };
interface State {
  scale: number;
  cx: number;
  cy: number;
}

/** One step of critical damping (a spring that never overshoots); velocity carries from step to step. */
function damp(cur: number, vel: { v: number }, target: number, smoothSec: number, dt: number): number {
  const omega = 2 / smoothSec;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const change = cur - target;
  const temp = (vel.v + omega * change) * dt;
  vel.v = (vel.v - omega * temp) * decay;
  return target + (change + temp) * decay;
}

/**
 * The camera path for a list of shots: a spring chases whatever the current shot looks at (or the
 * whole page when none is), solved once at the output frame rate so every export is identical.
 * One keyframe per frame while moving; none while at rest.
 */
export function solveCamera(shots: Shot[], viewport: Viewport, o: CameraOptions): ZoomKeyframe[] {
  if (shots.length === 0) return [];
  const sorted = [...shots].sort((a, b) => a.start - b.start);
  const rest: State = { scale: 1, cx: viewport.width / 2, cy: viewport.height / 2 };
  const dtMs = 1000 / o.fps;
  const dt = dtMs / 1000;
  const smoothSec = o.smoothMs / 1000;

  // the camera heads for a shot `leadMs` early, but never before the previous shot's own moment has happened
  const wake = sorted.map((s, i) => (i === 0 ? s.start - o.leadMs : Math.max(s.start - o.leadMs, sorted[i - 1].start)));
  const activeAt = (t: number): Shot | null => {
    let found: Shot | null = null;
    sorted.forEach((s, i) => {
      if (wake[i] <= t && t < s.end) found = s;
    });
    return found;
  };

  const out: ZoomKeyframe[] = [];
  const emit = (t: number, s: State) => out.push({ t, scale: s.scale, cx: s.cx, cy: s.cy });
  const cur: State = { ...rest };
  const vel = { s: { v: 0 }, x: { v: 0 }, y: { v: 0 } };
  let t = Math.max(0, wake[0]);
  emit(t, cur);

  const settled = () =>
    Math.abs(cur.scale - 1) < 0.002 &&
    Math.abs(cur.cx - rest.cx) < 0.5 &&
    Math.abs(cur.cy - rest.cy) < 0.5 &&
    Math.abs(vel.s.v) < 0.01 &&
    Math.abs(vel.x.v) < 1 &&
    Math.abs(vel.y.v) < 1;

  for (let guard = 0; guard < 5_000_000; guard++) {
    const active = activeAt(t);
    if (!active && settled()) {
      Object.assign(cur, rest);
      if (out[out.length - 1].t === t) out.pop(); // the frame we just solved is the rest frame
      emit(t, cur);
      const nextWake = wake.find((w) => w > t);
      if (nextWake === undefined) break;
      t = Math.max(t + dtMs, nextWake);
      emit(t, cur);
      vel.s.v = vel.x.v = vel.y.v = 0;
      continue;
    }
    const target: State = active ? { scale: active.scale, cx: active.cx, cy: active.cy } : rest;
    t += dtMs;
    cur.scale = damp(cur.scale, vel.s, target.scale, smoothSec, dt);
    cur.cx = damp(cur.cx, vel.x, target.cx, smoothSec, dt);
    cur.cy = damp(cur.cy, vel.y, target.cy, smoothSec, dt);
    emit(t, cur);
  }
  return out;
}
