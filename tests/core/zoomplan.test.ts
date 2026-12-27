import { describe, expect, it } from 'vitest';
import { planZoom, ZOOM_PRESETS, zoomAt } from '../../src/core/zoomplan';
import type { Box, RecEvent } from '../../src/project/types';

const vp = { width: 1920, height: 1080 };
const click = (t: number, box: Box | null, x = 0, y = 0): RecEvent => ({
  t,
  type: 'click',
  x,
  y,
  box,
  selector: null,
  text: null,
});
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });

describe('planZoom', () => {
  it('a click zooms in by the time it lands, holds, and returns to exact rest', () => {
    const plan = planZoom([click(5000, box(900, 500, 300, 60))], vp);
    expect(plan.interp).toBe('linear');
    expect(zoomAt(plan, 4000, vp).scale).toBe(1);
    expect(zoomAt(plan, 5000, vp).scale).toBeGreaterThan(1.5);
    expect(zoomAt(plan, 6400, vp).scale).toBeCloseTo(2.24, 1);
    expect(zoomAt(plan, 6400, vp).cx).toBeCloseTo(1050, -1);
    expect(zoomAt(plan, 12_000, vp)).toEqual({ scale: 1, cx: 960, cy: 540 });
    expect(plan.shots).toHaveLength(1);
    expect(plan.shots![0]).toMatchObject({ t0: 5000, t1: 6500, rect: box(900, 500, 300, 60) });
  });

  it('clicks 1.2 s apart pan between targets without going back to 1x', () => {
    const plan = planZoom([click(5000, box(900, 500, 300, 60)), click(6200, box(300, 200, 300, 60))], vp);
    for (let t = 5300; t <= 7000; t += 50) expect(zoomAt(plan, t, vp).scale).toBeGreaterThan(1.5);
    expect(zoomAt(plan, 7600, vp).cx).toBeLessThan(700);
  });

  it('clicks 5 s apart zoom out in between', () => {
    const a = box(900, 500, 300, 60);
    const plan = planZoom([click(5000, a), click(10_000, a)], vp);
    expect(zoomAt(plan, 8800, vp).scale).toBe(1);
  });

  it('a navigation shortly after a click holds the zoom, then lets go; the cross-fade is recorded', () => {
    const plan = planZoom([click(5000, box(900, 500, 300, 60)), { t: 6000, type: 'navigate', url: '/n' }], vp);
    expect(zoomAt(plan, 5900, vp).scale).toBeGreaterThan(2);
    expect(zoomAt(plan, 9000, vp).scale).toBe(1);
    expect(plan.crossfades).toEqual([{ t: 6000, durationMs: 250 }]);
  });

  it('a click then a navigation 80 ms later does not snap out', () => {
    const plan = planZoom([click(5000, box(900, 500, 300, 60)), { t: 5080, type: 'navigate', url: '/n' }], vp);
    expect(zoomAt(plan, 5080, vp).scale).toBeGreaterThan(1.7);
    const kfs = plan.keyframes.filter((k) => k.t >= 5000 && k.t <= 5600);
    kfs.slice(1).forEach((k, i) => expect(Math.abs(k.scale - kfs[i].scale)).toBeLessThan(0.15));
  });

  it('typing keeps the zoom until the typing ends', () => {
    const plan = planZoom(
      [{ t: 1000, type: 'type-start', box: box(800, 500, 480, 44), selector: null }, { t: 7000, type: 'type-end' }],
      vp,
    );
    expect(zoomAt(plan, 4000, vp).scale).toBeCloseTo(1.4, 1);
    expect(zoomAt(plan, 7000, vp).scale).toBeCloseTo(1.4, 1);
    expect(zoomAt(plan, 12_000, vp).scale).toBe(1);
  });

  it('a cursor resting on something for a second brings the camera over to it', () => {
    const plan = planZoom(
      [
        { t: 100, type: 'move', x: 1500, y: 300 },
        { t: 700, type: 'move', x: 900, y: 500 },
        { t: 1000, type: 'move', x: 600, y: 700 },
        { t: 2400, type: 'move', x: 1500, y: 300 },
      ],
      vp,
    );
    expect(zoomAt(plan, 2000, vp).scale).toBeGreaterThan(1.4);
    expect(zoomAt(plan, 2000, vp).cx).toBeLessThan(800);
  });

  it('scrolls and quick moves make no plan', () => {
    const plan = planZoom(
      [{ t: 100, type: 'move', x: 5, y: 5 }, { t: 200, type: 'scroll', dy: 40 }, { t: 300, type: 'type-end' }],
      vp,
    );
    expect(plan.keyframes).toEqual([]);
    expect(plan.crossfades).toEqual([]);
  });

  it('the plan is the same every time', () => {
    const ev = [click(2000, box(100, 100, 200, 40)), click(3500, box(1400, 800, 200, 40))];
    expect(planZoom(ev, vp)).toEqual(planZoom(ev, vp));
  });

  it('the zoom strength presets change how deep it goes', () => {
    const ev = [click(5000, box(1000, 500, 60, 30))];
    const subtle = zoomAt(planZoom(ev, vp, ZOOM_PRESETS.subtle), 6000, vp).scale;
    const punchy = zoomAt(planZoom(ev, vp, ZOOM_PRESETS.punchy), 6000, vp).scale;
    expect(punchy).toBeGreaterThan(subtle);
  });
});

describe('zoomAt', () => {
  it('no keyframes gives identity', () => {
    expect(zoomAt({ keyframes: [], crossfades: [] }, 1234, vp)).toEqual({ scale: 1, cx: 960, cy: 540 });
  });

  it('a solved path rises smoothly into the target and ends exactly at rest', () => {
    const plan = planZoom([click(5000, box(900, 500, 300, 60))], vp);
    expect(zoomAt(plan, 5000, vp).scale).toBeGreaterThan(1.5);
    expect(zoomAt(plan, 9999, vp).scale).toBe(1);
    let prev = 0;
    for (let t = 4600; t <= 5600; t += 20) {
      const s = zoomAt(plan, t, vp).scale;
      expect(s).toBeGreaterThanOrEqual(prev);
      prev = s;
    }
  });
});

describe('the camera has arrived when the click happens', () => {
  const small = { width: 1280, height: 720 };
  const inView = (plan: ReturnType<typeof planZoom>, t: number, x: number, y: number) => {
    const z = zoomAt(plan, t, small);
    return Math.abs(x - z.cx) <= small.width / (2 * z.scale) && Math.abs(y - z.cy) <= small.height / (2 * z.scale);
  };
  it('after a long pan across the page', () => {
    const plan = planZoom([click(1000, box(60, 80, 80, 40)), click(2500, box(1100, 600, 80, 40))], small);
    expect(inView(plan, 2500, 1140, 620)).toBe(true);
  });
  it('and a quick second click does not pull the camera away before the first click', () => {
    const plan = planZoom([click(1000, box(60, 80, 80, 40)), click(1300, box(1100, 600, 80, 40))], small);
    expect(inView(plan, 1000, 100, 100)).toBe(true);
  });
});

describe('zoomAt interpolation', () => {
  const kfs = [
    { t: 0, scale: 1, cx: 960, cy: 540 },
    { t: 100, scale: 2, cx: 960, cy: 540 },
  ];
  it('linear plans interpolate linearly', () => {
    expect(zoomAt({ keyframes: kfs, crossfades: [], interp: 'linear' }, 25, vp).scale).toBeCloseTo(1.25, 9);
  });
  it('plans without interp keep the eased curve', () => {
    expect(zoomAt({ keyframes: kfs, crossfades: [] }, 25, vp).scale).toBeLessThan(1.1);
  });
});
