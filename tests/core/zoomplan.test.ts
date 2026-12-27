import { describe, expect, it } from 'vitest';
import { planZoom, zoomAt } from '../../src/core/zoomplan';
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
const scaleOneCount = (kfs: { scale: number }[]) => kfs.filter((k) => k.scale === 1).length;

describe('planZoom', () => {
  it('single click with box', () => {
    const plan = planZoom([click(5000, box(900, 500, 300, 60))], vp);
    expect(plan.keyframes.map((k) => k.t)).toEqual([4600, 5000, 6500, 7000]);
    expect(plan.keyframes[0]).toEqual({ t: 4600, scale: 1, cx: 960, cy: 540 });
    expect(plan.keyframes[1].scale).toBeCloseTo(2.24, 6);
    expect(plan.keyframes[1].cx).toBeCloseTo(1050, 6);
    expect(plan.keyframes[1].cy).toBeCloseTo(530, 6);
    expect(plan.keyframes[2]).toEqual({ ...plan.keyframes[1], t: 6500 });
    expect(plan.keyframes[3]).toEqual({ t: 7000, scale: 1, cx: 960, cy: 540 });
  });

  it('click without box uses fallback scale at the point', () => {
    const plan = planZoom([click(5000, null, 800, 400)], vp);
    expect(plan.keyframes[1]).toMatchObject({ t: 5000, scale: 1.6, cx: 800, cy: 400 });
  });

  it('corner click clamps the window inside the viewport', () => {
    const plan = planZoom([click(5000, box(1850, 1040, 60, 30))], vp);
    expect(plan.keyframes[1]).toMatchObject({ scale: 2.5, cx: 1536, cy: 864 });
  });

  it('large box floors at the minimum scale', () => {
    const plan = planZoom([click(5000, box(100, 100, 1500, 700))], vp);
    expect(plan.keyframes[1].scale).toBe(1.3);
  });

  it('two clicks 1200 ms apart merge into one zoom with a pan', () => {
    const a = box(900, 500, 300, 60);
    const b = box(300, 200, 300, 60);
    const plan = planZoom([click(5000, a), click(6200, b)], vp);
    expect(scaleOneCount(plan.keyframes)).toBe(2);
    const pan = plan.keyframes.find((k) => k.t === 5900)!;
    expect(pan).toMatchObject({ cx: 1050, cy: 530 });
    expect(plan.keyframes.find((k) => k.t === 6200)!.cx).toBeCloseTo(450, 6);
  });

  it('two clicks 5000 ms apart do not merge', () => {
    const a = box(900, 500, 300, 60);
    const plan = planZoom([click(5000, a), click(10_000, a)], vp);
    expect(scaleOneCount(plan.keyframes)).toBe(4);
  });

  it('a navigation shortly after a click holds the zoom through it and pulls back during the cross-fade', () => {
    const plan = planZoom(
      [click(5000, box(900, 500, 300, 60)), { t: 6000, type: 'navigate', url: '/next' }],
      vp,
    );
    expect(plan.keyframes.map((k) => k.t)).toEqual([4600, 5000, 6000, 6250]);
    expect(plan.keyframes[2].scale).toBeCloseTo(2.24, 6);
    expect(plan.keyframes[3]).toEqual({ t: 6250, scale: 1, cx: 960, cy: 540 });
    expect(plan.crossfades).toEqual([{ t: 6000, durationMs: 250 }]);
  });

  it('click then navigate 80 ms later does not snap out', () => {
    const plan = planZoom(
      [click(5000, box(900, 500, 300, 60)), { t: 5080, type: 'navigate', url: '/next' }],
      vp,
    );
    expect(plan.keyframes.map((k) => k.t)).toEqual([4600, 5000, 5080, 5330]);
    expect(zoomAt(plan, 5080, vp).scale).toBeCloseTo(2.24, 6);
  });

  it('a navigation after the zoom has already ended only adds a crossfade', () => {
    const plan = planZoom(
      [click(5000, box(900, 500, 300, 60)), { t: 9000, type: 'navigate', url: '/next' }],
      vp,
    );
    expect(plan.keyframes.map((k) => k.t)).toEqual([4600, 5000, 6500, 7000]);
    expect(plan.crossfades).toEqual([{ t: 9000, durationMs: 250 }]);
  });

  it('typing holds the zoom until the typing ends', () => {
    const plan = planZoom(
      [
        { t: 1000, type: 'type-start', box: box(800, 500, 480, 44), selector: null },
        { t: 7000, type: 'type-end' },
      ],
      vp,
    );
    expect(plan.keyframes.map((k) => k.t)).toEqual([600, 1000, 8500, 9000]);
    expect(zoomAt(plan, 4000, vp).scale).toBeCloseTo(1.4, 6);
  });

  it('keyframe times are strictly increasing', () => {
    const a = box(900, 500, 300, 60);
    const plan = planZoom([click(100, a), click(2300, a), click(4500, a), { t: 4600, type: 'navigate', url: '/x' }], vp);
    plan.keyframes.slice(1).forEach((k, i) => expect(k.t).toBeGreaterThan(plan.keyframes[i].t));
    expect(plan.keyframes[0].t).toBeGreaterThanOrEqual(0);
  });

  it('type-start with box zooms like a click', () => {
    const plan = planZoom([{ t: 3000, type: 'type-start', box: box(800, 500, 480, 44), selector: null }], vp);
    expect(plan.keyframes[1]).toMatchObject({ t: 3000, scale: 1.4, cx: 1040, cy: 522 });
  });

  it('scroll and move events produce no keyframes', () => {
    const plan = planZoom(
      [
        { t: 100, type: 'move', x: 5, y: 5 },
        { t: 200, type: 'scroll', dy: 40 },
        { t: 300, type: 'type-end' },
      ],
      vp,
    );
    expect(plan.keyframes).toEqual([]);
    expect(plan.crossfades).toEqual([]);
  });
});

describe('zoomAt', () => {
  it('no keyframes gives identity', () => {
    expect(zoomAt({ keyframes: [], crossfades: [] }, 1234, vp)).toEqual({ scale: 1, cx: 960, cy: 540 });
  });

  it('hits keyframe values at keyframe times and is monotone between two keyframes', () => {
    const plan = planZoom([click(5000, box(900, 500, 300, 60))], vp);
    expect(zoomAt(plan, 5000, vp).scale).toBeCloseTo(2.24, 6);
    expect(zoomAt(plan, 7000, vp).scale).toBe(1);
    expect(zoomAt(plan, 9999, vp).scale).toBe(1);
    let prev = 0;
    for (let t = 4600; t <= 5000; t += 20) {
      const s = zoomAt(plan, t, vp).scale;
      expect(s).toBeGreaterThanOrEqual(prev);
      prev = s;
    }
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
