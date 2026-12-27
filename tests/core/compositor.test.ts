import { describe, expect, it } from 'vitest';
import { frameState, frameUrl, outputSize, totalFrames, type RenderJob } from '../../src/core/compositor';
import { planZoom, zoomAt } from '../../src/core/zoomplan';
import type { RecEvent, TimeMap, ZoomPlan } from '../../src/project/types';

const viewport = { width: 1280, height: 720 };
const identityMap: TimeMap = {
  segments: [{ kind: 'gap', srcStart: 0, srcEnd: 10_000, outStart: 0, outEnd: 10_000, speed: 1, hold: 0 }],
  totalOutMs: 10_000,
};
const job = (over: Partial<RenderJob> = {}): RenderJob => ({
  viewport,
  fps: 30,
  totalOutMs: 10_000,
  srcFrameCount: 300,
  timeMap: identityMap,
  zoomPlan: { keyframes: [], crossfades: [] },
  events: [],
  framesDir: '/tmp/frames',
  outScale: 1,
  srcScale: 2,
  source: 'auto',
  dom: null,
  ...over,
});
const move = (t: number, x: number, y: number): RecEvent => ({ t, type: 'move', x, y });
const click = (t: number, x: number, y: number): RecEvent => ({
  t,
  type: 'click',
  x,
  y,
  box: null,
  selector: null,
  text: null,
});

describe('frameState', () => {
  it('srcFrame follows outToSrc and clamps past the end', () => {
    expect(frameState(job(), 30).srcFrame).toBe(30);
    expect(frameState(job(), 400).srcFrame).toBe(299);
  });

  it('cursor is null before the first move and interpolates halfway between two moves', () => {
    const j = job({ events: [move(1000, 0, 0), move(2000, 100, 200)] });
    expect(frameState(j, 0).cursor).toBeNull();
    expect(frameState(j, 45).cursor!.x).toBeCloseTo(50, 6);
    expect(frameState(j, 45).cursor!.y).toBeCloseTo(100, 6);
    expect(frameState(j, 120).cursor).toEqual({ x: 100, y: 200 });
  });

  it('the cursor shrinks as a click lands and recovers', () => {
    const j = job({ events: [click(1000, 40, 50)] });
    expect(frameState(j, 20).press).toBe(1);
    expect(frameState(j, 33).press).toBeLessThan(1);
    expect(frameState(j, 45).press).toBe(1);
  });

  it('ripple progress is 0.5 at 200 ms after a click and gone at 400 ms', () => {
    const j = job({ events: [click(1000, 40, 50)] });
    expect(frameState(j, 36).ripples).toEqual([{ x: 40, y: 50, progress: 0.5 }]);
    expect(frameState(j, 42).ripples).toEqual([]);
    expect(frameState(j, 20).ripples).toEqual([]);
  });

  it('the spotlight is off unless asked for, then fades in and out around a shot', () => {
    const zoomPlan: ZoomPlan = { keyframes: [], crossfades: [], shots: [{ t0: 1000, t1: 3000, rect: { x: 10, y: 20, w: 100, h: 50 } }] };
    expect(frameState(job({ zoomPlan }), 45).spotlight).toBeNull();
    const on = job({ zoomPlan, spotlight: true });
    expect(frameState(on, 20).spotlight).toBeNull();
    expect(frameState(on, 33).spotlight!.alpha).toBeCloseTo(0.4, 1);
    expect(frameState(on, 60).spotlight).toEqual({ rect: { x: 10, y: 20, w: 100, h: 50 }, alpha: 1 });
    expect(frameState(on, 86).spotlight!.alpha).toBeLessThan(1);
    expect(frameState(on, 100).spotlight).toBeNull();
  });

  it('shots that follow each other directly keep the spotlight lit at the join', () => {
    const rect = { x: 0, y: 0, w: 10, h: 10 };
    const zoomPlan: ZoomPlan = { keyframes: [], crossfades: [], shots: [{ t0: 1000, t1: 2000, rect }, { t0: 2000, t1: 3000, rect }] };
    expect(frameState(job({ zoomPlan, spotlight: true }), 60).spotlight!.alpha).toBe(1);
  });

  it('the lit region glides from one shot to the next', () => {
    const zoomPlan: ZoomPlan = {
      keyframes: [],
      crossfades: [],
      shots: [{ t0: 1000, t1: 2000, rect: { x: 0, y: 0, w: 10, h: 10 } }, { t0: 2000, t1: 3000, rect: { x: 100, y: 0, w: 10, h: 10 } }],
    };
    const j = job({ zoomPlan, spotlight: true });
    const mid = frameState(j, 62).spotlight!.rect.x; // 2067 ms: a quarter of the way
    expect(mid).toBeGreaterThan(10);
    expect(mid).toBeLessThan(60);
    expect(frameState(j, 75).spotlight!.rect.x).toBe(100);
  });

  it('shots with no real element light nothing', () => {
    const zoomPlan: ZoomPlan = { keyframes: [], crossfades: [], shots: [{ t0: 1000, t1: 3000, rect: null }] };
    expect(frameState(job({ zoomPlan, spotlight: true }), 60).spotlight).toBeNull();
  });

  it('a short first shot does not pop the spotlight on when the next shot follows it', () => {
    const rect = { x: 0, y: 0, w: 10, h: 10 };
    const zoomPlan: ZoomPlan = { keyframes: [], crossfades: [], shots: [{ t0: 1000, t1: 1100, rect }, { t0: 1100, t1: 3000, rect }] };
    const j = job({ zoomPlan, spotlight: true });
    const a = frameState(j, 32).spotlight!.alpha; // 1067 ms
    const b = frameState(j, 34).spotlight!.alpha; // 1133 ms
    expect(b - a).toBeLessThan(0.3);
  });

  it('a neighbour with nothing to light does not hold the spotlight on', () => {
    const rect = { x: 0, y: 0, w: 10, h: 10 };
    const zoomPlan: ZoomPlan = { keyframes: [], crossfades: [], shots: [{ t0: 1000, t1: 3000, rect }, { t0: 3000, t1: 4000, rect: null }] };
    const j = job({ zoomPlan, spotlight: true });
    expect(frameState(j, 89).spotlight!.alpha).toBeLessThan(0.5); // 2967 ms: fading out
  });

  it('crossfade alpha is 1 at the navigation frame, 0.5 halfway, and null after', () => {
    const zoomPlan: ZoomPlan = { keyframes: [], crossfades: [{ t: 2000, durationMs: 200 }] };
    const j = job({ zoomPlan });
    expect(frameState(j, 60).fade).toEqual({ fromSrcFrame: 59, alpha: 1 });
    expect(frameState(j, 63).fade?.alpha).toBeCloseTo(0.5, 6);
    expect(frameState(j, 67).fade).toBeNull();
    expect(frameState(j, 59).fade).toBeNull();
  });

  it('scale/cx/cy equal zoomAt at the frame time', () => {
    const zoomPlan = planZoom(
      [{ t: 5000, type: 'click', x: 0, y: 0, box: { x: 500, y: 300, w: 200, h: 40 }, selector: null, text: null }],
      viewport,
    );
    const j = job({ zoomPlan });
    const s = frameState(j, 150);
    const z = zoomAt(zoomPlan, 5000, viewport);
    expect(s.scale).toBeCloseTo(z.scale, 9);
    expect(s.cx).toBeCloseTo(z.cx, 9);
    expect(s.cy).toBeCloseTo(z.cy, 9);
    expect(s.scale).toBeGreaterThan(1);
  });
});

describe('totalFrames', () => {
  it('10 000 ms at 30 fps is 300 frames', () => {
    expect(totalFrames(job())).toBe(300);
  });
});

describe('frameUrl', () => {
  it('encodes spaces, # ? and % so unusual project paths still load', () => {
    expect(frameUrl('/tmp/demo #1/frames', 0)).toBe('file:///tmp/demo%20%231/frames/000001.jpg');
    expect(frameUrl('/a/b?c%d', 41)).toBe('file:///a/b%3Fc%25d/000042.jpg');
  });
  it('leaves ordinary paths readable', () => {
    expect(frameUrl('/Users/me/proj/work/frames', 9)).toBe('file:///Users/me/proj/work/frames/000010.jpg');
  });
});

describe('outputSize', () => {
  it('equals the viewport at outScale 1 and doubles at outScale 2', () => {
    expect(outputSize(job({ outScale: 1 }))).toEqual({ width: 1280, height: 720 });
    expect(outputSize(job({ outScale: 2 }))).toEqual({ width: 2560, height: 1440 });
  });
});
