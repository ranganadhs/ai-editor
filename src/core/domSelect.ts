import type { DomSession } from '../project/dom';
import type { Box } from '../project/types';
import { srcMsAt, totalFrames, type RenderJob } from './compositor';
import { zoomAt } from './zoomplan';

/** The page session that was open at a source time, or null. The last session also matches its own end. */
export function sessionAt(sessions: DomSession[], srcMs: number): DomSession | null {
  for (let i = 0; i < sessions.length; i++) {
    const s = sessions[i];
    const last = i === sessions.length - 1;
    if (srcMs >= s.startMs && (srcMs < s.endMs || (last && srcMs === s.endMs))) return s;
  }
  return null;
}

/**
 * The replayed page is used only where the recorded pixels would have to be stretched: when the camera is zoomed in so far
 * that zoom times output scale passes the capture scale. Everywhere else the (cheap) recorded video is just as sharp.
 */
export function chooseSource(a: {
  zoomScale: number;
  outScale: number;
  captureScale: number;
  replayable: boolean;
  setting: 'auto' | 'pixel';
}): 'dom' | 'pixel' {
  return a.setting === 'auto' && a.replayable && a.zoomScale * a.outScale > a.captureScale ? 'dom' : 'pixel';
}

/** The part of the page the camera shows, in CSS pixels, kept inside the viewport. */
export function viewRect(zoom: { scale: number; cx: number; cy: number }, size: { width: number; height: number }): Box {
  const w = size.width / zoom.scale;
  const h = size.height / zoom.scale;
  const x = Math.min(Math.max(zoom.cx - w / 2, 0), size.width - w);
  const y = Math.min(Math.max(zoom.cy - h / 2, 0), size.height - h);
  return { x, y, w, h };
}

/**
 * For every output frame that would use the replayed page, the source times grouped by page session (at most three per
 * session: first, middle, last). The renderer test-captures these before the render starts.
 */
export function planDomUse(job: RenderJob): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!job.dom || job.source === 'pixel') return out;
  const used = new Map<string, number[]>();
  const n = totalFrames(job);
  for (let i = 0; i < n; i++) {
    const t = (i * 1000) / job.fps;
    const zoom = zoomAt(job.zoomPlan, t, job.viewport);
    if (zoom.scale * job.outScale <= job.srcScale) continue; // cheap exit before the session lookup
    const srcMs = srcMsAt(job, i);
    const session = sessionAt(job.dom.sessions, srcMs);
    const source = chooseSource({
      zoomScale: zoom.scale,
      outScale: job.outScale,
      captureScale: job.srcScale,
      replayable: session?.replayable ?? false,
      setting: job.source,
    });
    if (source !== 'dom' || !session) continue;
    const list = used.get(session.id) ?? [];
    list.push(srcMs);
    used.set(session.id, list);
  }
  for (const [id, times] of used) {
    const unique = [...new Set(times)].sort((a, b) => a - b);
    const picks = [unique[0], unique[Math.floor(unique.length / 2)], unique[unique.length - 1]];
    out.set(id, [...new Set(picks)]);
  }
  return out;
}
