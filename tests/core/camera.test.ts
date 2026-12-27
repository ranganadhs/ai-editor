import { describe, expect, it } from 'vitest';
import { solveCamera } from '../../src/core/camera';
import { zoomAt } from '../../src/core/zoomplan';
import type { Shot } from '../../src/core/shots';

const vp = { width: 1920, height: 1080 };
const O = { fps: 30, leadMs: 400, smoothMs: 450 };
const shot = (start: number, end: number, scale = 2, cx = 1200, cy = 600): Shot => ({ start, end, scale, cx, cy, rect: { x: 0, y: 0, w: 10, h: 10 } });
const plan = (kfs: ReturnType<typeof solveCamera>) => ({ keyframes: kfs, crossfades: [], interp: 'linear' as const });

describe('solveCamera', () => {
  it('no shots, no keyframes', () => {
    expect(solveCamera([], vp, O)).toEqual([]);
  });

  it('one shot: starts at rest, gets there, and ends exactly at rest', () => {
    const kfs = solveCamera([shot(5000, 7000)], vp, O);
    expect(kfs[0]).toMatchObject({ scale: 1, cx: 960, cy: 540 });
    expect(kfs[0].t).toBeLessThanOrEqual(4600);
    expect(kfs[kfs.length - 1]).toMatchObject({ scale: 1, cx: 960, cy: 540 });
    const p = plan(kfs);
    expect(zoomAt(p, 5000 + 1.5 * O.smoothMs, vp).scale).toBeGreaterThan(1.9);
    expect(zoomAt(p, 6900, vp).scale).toBeCloseTo(2, 1);
    expect(zoomAt(p, 20_000, vp).scale).toBe(1);
  });

  it('keyframes are one per frame, strictly increasing and never negative', () => {
    const kfs = solveCamera([shot(100, 900)], vp, O);
    expect(kfs[0].t).toBeGreaterThanOrEqual(0);
    kfs.slice(1).forEach((k, i) => {
      expect(k.t).toBeGreaterThan(kfs[i].t);
      expect(k.t - kfs[i].t).toBeLessThanOrEqual(1000 / 30 + 1e-6);
    });
  });

  it('motion is continuous: no frame-to-frame jump in scale bigger than 0.12', () => {
    const kfs = solveCamera([shot(1000, 3000), shot(3200, 5000, 1.6, 500, 300)], vp, O);
    kfs.slice(1).forEach((k, i) => expect(Math.abs(k.scale - kfs[i].scale)).toBeLessThan(0.12));
  });

  it('two shots that touch never fall back to rest in between', () => {
    const kfs = solveCamera([shot(1000, 3000), shot(3000, 5000, 1.6, 500, 300)], vp, O);
    const between = kfs.filter((k) => k.t > 1800 && k.t < 4900);
    expect(Math.min(...between.map((k) => k.scale))).toBeGreaterThan(1.3);
    expect(kfs[kfs.length - 1].scale).toBe(1);
  });

  it('two shots far apart return to exact rest and skip the quiet stretch', () => {
    const kfs = solveCamera([shot(1000, 2000), shot(60_000, 61_000)], vp, O);
    expect(kfs.length).toBeLessThan(400);
    const idle = zoomAt(plan(kfs), 30_000, vp);
    expect(idle).toEqual({ scale: 1, cx: 960, cy: 540 });
  });

  it('is deterministic', () => {
    expect(solveCamera([shot(1000, 3000)], vp, O)).toEqual(solveCamera([shot(1000, 3000)], vp, O));
  });

  it('a shot at time zero clamps the lead to zero', () => {
    const kfs = solveCamera([shot(0, 1000)], vp, O);
    expect(kfs[0].t).toBe(0);
  });
});
