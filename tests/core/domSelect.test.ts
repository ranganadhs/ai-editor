import { describe, expect, it } from 'vitest';
import type { RenderJob } from '../../src/core/compositor';
import { srcMsAt } from '../../src/core/compositor';
import { chooseSource, planDomUse, sessionAt, viewRect } from '../../src/core/domSelect';
import type { DomSession } from '../../src/project/dom';
import type { TimeMap, ZoomPlan } from '../../src/project/types';

const viewport = { width: 1280, height: 720 };
const identityMap: TimeMap = {
  segments: [{ kind: 'gap', srcStart: 0, srcEnd: 10_000, outStart: 0, outEnd: 10_000, speed: 1, hold: 0 }],
  totalOutMs: 10_000,
};
const session = (id: string, startMs: number, endMs: number, replayable = true): DomSession => ({ id, url: '', startMs, endMs, replayable, reasons: [] });
const zoomed = (scale: number): ZoomPlan => ({
  keyframes: [
    { t: 500, scale: 1, cx: 640, cy: 360 },
    { t: 1000, scale, cx: 640, cy: 360 },
    { t: 3000, scale, cx: 640, cy: 360 },
    { t: 3500, scale: 1, cx: 640, cy: 360 },
  ],
  crossfades: [],
});
const job = (over: Partial<RenderJob> = {}): RenderJob => ({
  viewport,
  fps: 30,
  totalOutMs: 10_000,
  srcFrameCount: 300,
  timeMap: identityMap,
  zoomPlan: zoomed(3),
  events: [],
  framesDir: '/tmp/frames',
  outScale: 1,
  srcScale: 2,
  source: 'auto',
  dom: { dir: '/tmp/dom', sessions: [session('a', 0, 10_000)] },
  ...over,
});

describe('sessionAt', () => {
  const sessions = [session('a', 100, 2000), session('b', 2000, 5000)];
  it('finds the session containing a time', () => {
    expect(sessionAt(sessions, 100)?.id).toBe('a');
    expect(sessionAt(sessions, 1999)?.id).toBe('a');
    expect(sessionAt(sessions, 2000)?.id).toBe('b');
  });
  it('the last session also matches its end', () => {
    expect(sessionAt(sessions, 5000)?.id).toBe('b');
  });
  it('is null before the first session, after the last, and with no sessions', () => {
    expect(sessionAt(sessions, 50)).toBeNull();
    expect(sessionAt(sessions, 5001)).toBeNull();
    expect(sessionAt([], 10)).toBeNull();
  });
});

describe('chooseSource', () => {
  const base = { zoomScale: 1, outScale: 1, captureScale: 2, replayable: true, setting: 'auto' as const };
  it('is pixel at zoom 2 at standard quality (2 x 1 is not above 2)', () => {
    expect(chooseSource({ ...base, zoomScale: 2 })).toBe('pixel');
  });
  it('is dom at zoom 2.5 at standard quality', () => {
    expect(chooseSource({ ...base, zoomScale: 2.5 })).toBe('dom');
  });
  it('is dom at zoom 1.2 at high quality (1.2 x 2 is above 2)', () => {
    expect(chooseSource({ ...base, zoomScale: 1.2, outScale: 2 })).toBe('dom');
  });
  it('is pixel when the session is not replayable', () => {
    expect(chooseSource({ ...base, zoomScale: 3, replayable: false })).toBe('pixel');
  });
  it('is pixel when the setting is pixel at any zoom', () => {
    expect(chooseSource({ ...base, zoomScale: 3, setting: 'pixel' })).toBe('pixel');
  });
});

describe('viewRect', () => {
  it('centres on cx,cy', () => {
    expect(viewRect({ scale: 2, cx: 640, cy: 360 }, viewport)).toEqual({ x: 320, y: 180, w: 640, h: 360 });
  });
  it('clamps at the edges', () => {
    expect(viewRect({ scale: 2, cx: 100, cy: 50 }, viewport)).toEqual({ x: 0, y: 0, w: 640, h: 360 });
    expect(viewRect({ scale: 2, cx: 1270, cy: 715 }, viewport)).toEqual({ x: 640, y: 360, w: 640, h: 360 });
  });
  it('is the whole viewport at scale 1', () => {
    expect(viewRect({ scale: 1, cx: 640, cy: 360 }, viewport)).toEqual({ x: 0, y: 0, w: 1280, h: 720 });
  });
});

describe('srcMsAt', () => {
  it('maps an output frame to source time through the time map', () => {
    expect(srcMsAt(job(), 30)).toBe(1000);
  });
});

describe('planDomUse', () => {
  it('is empty when the job has no dom', () => {
    expect(planDomUse(job({ dom: null })).size).toBe(0);
  });
  it('is empty when source is pixel', () => {
    expect(planDomUse(job({ source: 'pixel' })).size).toBe(0);
  });
  it('is empty when there is no zoom', () => {
    expect(planDomUse(job({ zoomPlan: { keyframes: [], crossfades: [] } })).size).toBe(0);
  });
  it('returns at most three ascending unique samples per session, inside the zoomed span', () => {
    const plan = planDomUse(job());
    const samples = plan.get('a')!;
    expect(samples.length).toBeGreaterThanOrEqual(2);
    expect(samples.length).toBeLessThanOrEqual(3);
    expect([...samples].sort((x, y) => x - y)).toEqual(samples);
    expect(new Set(samples).size).toBe(samples.length);
    for (const t of samples) {
      expect(t).toBeGreaterThanOrEqual(500);
      expect(t).toBeLessThanOrEqual(3500);
    }
  });
  it('skips non-replayable sessions', () => {
    expect(planDomUse(job({ dom: { dir: '/d', sessions: [session('a', 0, 10_000, false)] } })).size).toBe(0);
  });
  it('a mild zoom at standard quality uses no dom', () => {
    expect(planDomUse(job({ zoomPlan: zoomed(2) })).size).toBe(0);
  });
  it('keys samples by the session that is open at that source time', () => {
    const plan = planDomUse(job({ dom: { dir: '/d', sessions: [session('a', 0, 2000), session('b', 2000, 10_000)] } }));
    expect([...plan.keys()].sort()).toEqual(['a', 'b']);
    for (const t of plan.get('a')!) expect(t).toBeLessThan(2000);
    for (const t of plan.get('b')!) expect(t).toBeGreaterThanOrEqual(2000);
  });
});
