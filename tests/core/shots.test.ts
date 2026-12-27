import { describe, expect, it } from 'vitest';
import { planShots, type ShotOptions } from '../../src/core/shots';
import type { Box, RecEvent } from '../../src/project/types';

const vp = { width: 1920, height: 1080 };
const O: ShotOptions = {
  minScale: 1.3, maxScale: 2.5, boxWidthFraction: 0.35, fallbackScale: 1.6,
  mergeWindowMs: 2000, holdMs: 1500, crossfadeMs: 250, dwellMs: 700, hoverScale: 1.5,
};
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const click = (t: number, b: Box | null, x = 0, y = 0): RecEvent => ({ t, type: 'click', x, y, box: b, selector: null, text: null });
const move = (t: number, x: number, y: number): RecEvent => ({ t, type: 'move', x, y });

describe('planShots', () => {
  it('a click with a box makes one shot held 1.5 s after the click', () => {
    const { shots } = planShots([click(5000, box(900, 500, 300, 60))], vp, O);
    expect(shots).toHaveLength(1);
    expect(shots[0]).toMatchObject({ start: 5000, end: 6500 });
    expect(shots[0].scale).toBeCloseTo(2.24, 6);
    expect(shots[0].cx).toBeCloseTo(1050, 6);
    expect(shots[0].rect).toEqual(box(900, 500, 300, 60));
  });

  it('a click without a box zooms to the fallback scale at the point', () => {
    const { shots } = planShots([click(5000, null, 800, 400)], vp, O);
    expect(shots[0]).toMatchObject({ scale: 1.6, cx: 800, cy: 400, rect: null });
  });

  it('a corner target stays inside the viewport and a large box floors at the minimum scale', () => {
    expect(planShots([click(5000, box(1850, 1040, 60, 30))], vp, O).shots[0]).toMatchObject({ scale: 2.5, cx: 1536, cy: 864 });
    expect(planShots([click(5000, box(100, 100, 1500, 700))], vp, O).shots[0].scale).toBe(1.3);
  });

  it('clicks within the merge window stay zoomed: the first shot runs until the next starts', () => {
    const a = box(900, 500, 300, 60);
    const { shots } = planShots([click(5000, a), click(6800, a)], vp, O);
    expect(shots[0].end).toBe(6800);
    expect(shots[1].end).toBe(8300);
  });

  it('clicks far apart do not merge', () => {
    const a = box(900, 500, 300, 60);
    const { shots } = planShots([click(5000, a), click(10_000, a)], vp, O);
    expect(shots[0].end).toBe(6500);
  });

  it('typing holds until the typing ends plus the hold', () => {
    const { shots } = planShots(
      [{ t: 1000, type: 'type-start', box: box(800, 500, 480, 44), selector: null }, { t: 7000, type: 'type-end' }],
      vp,
      O,
    );
    expect(shots[0]).toMatchObject({ start: 1000, end: 8500 });
  });

  it('a navigation during a shot ends it a cross-fade later and records the cross-fade', () => {
    const { shots, crossfades } = planShots([click(5000, box(900, 500, 300, 60)), { t: 5080, type: 'navigate', url: '/n' }], vp, O);
    expect(shots[0].end).toBe(5330);
    expect(crossfades).toEqual([{ t: 5080, durationMs: 250 }]);
  });

  it('a navigation after the shot ended only adds a cross-fade', () => {
    const { shots, crossfades } = planShots([click(5000, box(900, 500, 300, 60)), { t: 9000, type: 'navigate', url: '/n' }], vp, O);
    expect(shots[0].end).toBe(6500);
    expect(crossfades).toHaveLength(1);
  });

  it('a cursor resting 1 s makes a hover shot starting 300 ms in, ending when it moves on', () => {
    const { shots } = planShots([move(700, 100, 100), move(1000, 900, 500), move(1010, 902, 501), move(2200, 100, 100)], vp, O);
    expect(shots).toHaveLength(1);
    expect(shots[0]).toMatchObject({ start: 1300, end: 2200, scale: 1.5, cx: 900, cy: 500, rect: null });
  });

  it('a cursor that slows to a stop still counts as resting', () => {
    const ev = [880, 930, 942, 952, 958, 960].map((x, i) => move(1000 + i * 33, x, 500));
    ev.push(move(4200, 100, 100));
    const { shots } = planShots(ev, vp, O);
    expect(shots).toHaveLength(1);
    expect(Math.abs(shots[0].cx - 956)).toBeLessThan(15);
  });

  it('a cursor parked where it started, with no movement leading up to it, is not a hover', () => {
    expect(planShots([move(0, 500, 500), move(5000, 100, 100)], vp, O).shots).toEqual([]);
  });

  it('a hover followed by a click shortly after stays zoomed instead of letting go', () => {
    const { shots } = planShots(
      [move(700, 100, 100), move(1000, 900, 500), move(3500, 100, 100), click(5200, box(900, 500, 300, 60), 1000, 520)],
      vp,
      O,
    );
    expect(shots.length).toBeGreaterThan(1);
    expect(shots[0].end).toBe(shots[1].start);
  });

  it('a short pause, a final move, and a rest that ends in a click at the same spot make no hover shot', () => {
    expect(planShots([move(1000, 400, 300), move(1400, 900, 700)], vp, O).shots).toEqual([]);
    expect(planShots([move(1000, 400, 300)], vp, O).shots).toEqual([]);
    expect(planShots([move(1000, 400, 300), click(3000, box(380, 290, 60, 30), 410, 305)], vp, O).shots.map((s) => s.scale)).not.toContain(1.5);
  });

  it('a hover that overlaps a click shot is dropped', () => {
    const { shots } = planShots([click(5000, box(900, 500, 300, 60), 1000, 520), move(5500, 200, 200), move(7000, 600, 600)], vp, O);
    expect(shots).toHaveLength(1);
  });

  it('no events, or only scrolls, make no shots', () => {
    expect(planShots([], vp, O)).toEqual({ shots: [], crossfades: [] });
    expect(planShots([{ t: 5, type: 'scroll', dy: 3 }], vp, O).shots).toEqual([]);
  });
});
