import type { DomSession } from '../project/dom';
import type { Box, RecEvent, TimeMap, ZoomPlan } from '../project/types';
import { cursorAtSmooth, pressAt } from './cursorpath';
import { outToSrc } from './timemap';
import { zoomAt } from './zoomplan';

export interface RenderJob {
  viewport: { width: number; height: number };
  fps: number;
  totalOutMs: number;
  srcFrameCount: number;
  timeMap: TimeMap;
  zoomPlan: ZoomPlan;
  /** Events already remapped into output time. */
  events: RecEvent[];
  framesDir: string;
  /** Output pixels per CSS pixel: 1 for standard quality, 2 for high. */
  outScale: number;
  /** Pixels per CSS pixel in the recorded frames (the recording's dpr). */
  srcScale: number;
  source: 'auto' | 'pixel';
  /** Dim everything but what the camera is looking at. */
  spotlight?: boolean;
  /** The recorded pages, or null when the project has no DOM recording. */
  dom: { dir: string; sessions: DomSession[] } | null;
}

/** The size of the rendered video in pixels. */
export function outputSize(job: RenderJob): { width: number; height: number } {
  return { width: job.viewport.width * job.outScale, height: job.viewport.height * job.outScale };
}

export interface FrameState {
  srcFrame: number;
  scale: number;
  cx: number;
  cy: number;
  cursor: { x: number; y: number } | null;
  /** Cursor size factor: dips for a moment when a click lands. */
  press: number;
  ripples: { x: number; y: number; progress: number }[];
  fade: { fromSrcFrame: number; alpha: number } | null;
  /** The lit region (CSS pixels) and how strongly the rest is dimmed, 0..1. */
  spotlight: { rect: Box; alpha: number } | null;
}

export const RIPPLE_MS = 400;
export const SPOTLIGHT_FADE_MS = 250;

function spotlightAt(job: RenderJob, t: number): FrameState['spotlight'] {
  if (!job.spotlight || !job.zoomPlan.shots) return null;
  let best: FrameState['spotlight'] = null;
  for (const shot of job.zoomPlan.shots) {
    if (t < shot.t0 || t >= shot.t1) continue;
    const alpha = Math.min(1, (t - shot.t0) / SPOTLIGHT_FADE_MS, (shot.t1 - t) / SPOTLIGHT_FADE_MS);
    if (!best || alpha > best.alpha) best = { rect: shot.rect, alpha };
  }
  return best;
}

/** file:// URL of a source frame; each path segment is encoded so spaces, #, ? and % are safe. */
export function frameUrl(framesDir: string, index: number): string {
  const dir = framesDir
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `file://${dir}/${String(index + 1).padStart(6, '0')}.jpg`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** Source time (ms) shown by an output frame. */
export function srcMsAt(job: RenderJob, outFrame: number): number {
  return Math.max(0, outToSrc(job.timeMap, (outFrame * 1000) / job.fps));
}

export function totalFrames(job: RenderJob): number {
  return Math.ceil((job.totalOutMs * job.fps) / 1000);
}

export function frameState(job: RenderJob, outFrame: number): FrameState {
  const t = (outFrame * 1000) / job.fps;
  const toFrame = (srcMs: number) => clamp(Math.round((srcMs * job.fps) / 1000), 0, job.srcFrameCount - 1);
  const zoom = zoomAt(job.zoomPlan, t, job.viewport);

  const ripples: FrameState['ripples'] = [];
  for (const e of job.events) {
    if (e.type !== 'click') continue;
    const dt = t - e.t;
    if (dt >= 0 && dt < RIPPLE_MS) ripples.push({ x: e.x, y: e.y, progress: dt / RIPPLE_MS });
  }

  let fade: FrameState['fade'] = null;
  for (const cf of job.zoomPlan.crossfades) {
    const dt = t - cf.t;
    if (dt >= 0 && dt < cf.durationMs) {
      fade = {
        fromSrcFrame: clamp(toFrame(outToSrc(job.timeMap, cf.t)) - 1, 0, job.srcFrameCount - 1),
        alpha: 1 - dt / cf.durationMs,
      };
    }
  }

  return {
    srcFrame: toFrame(outToSrc(job.timeMap, t)),
    scale: zoom.scale,
    cx: zoom.cx,
    cy: zoom.cy,
    cursor: cursorAtSmooth(job.events, t),
    press: pressAt(job.events, t),
    ripples,
    fade,
    spotlight: spotlightAt(job, t),
  };
}
