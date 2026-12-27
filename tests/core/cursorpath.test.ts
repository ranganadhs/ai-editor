import { describe, expect, it } from 'vitest';
import { cursorAtSmooth, pressAt } from '../../src/core/cursorpath';
import type { RecEvent } from '../../src/project/types';

const move = (t: number, x: number, y: number): RecEvent => ({ t, type: 'move', x, y });
const click = (t: number, x: number, y: number): RecEvent => ({ t, type: 'click', x, y, box: null, selector: null, text: null });

describe('cursorAtSmooth', () => {
  it('is null before the first move and holds the last position after the end', () => {
    const ev = [move(1000, 10, 20), move(2000, 110, 220)];
    expect(cursorAtSmooth(ev, 500)).toBeNull();
    expect(cursorAtSmooth(ev, 9000)).toEqual({ x: 110, y: 220 });
  });

  it('leaves a straight constant-speed path unchanged', () => {
    const ev = Array.from({ length: 31 }, (_, i) => move(1000 + i * 33, i * 10, i * 20));
    const p = cursorAtSmooth(ev, 1000 + 15 * 33)!;
    expect(p.x).toBeCloseTo(150, 6);
    expect(p.y).toBeCloseTo(300, 6);
  });

  it('is exactly the click point at the moment of a click', () => {
    const ev = [move(1000, 0, 0), move(1033, 40, 5), move(1066, 20, 30), click(1100, 80, 60), move(1133, 90, 70)];
    expect(cursorAtSmooth(ev, 1100)).toEqual({ x: 80, y: 60 });
  });

  it('smooths jitter: the largest frame-to-frame step shrinks', () => {
    const ev = Array.from({ length: 60 }, (_, i) => move(1000 + i * 33, i * 8 + (i % 2 ? 9 : -9), 100 + (i % 3) * 6));
    const step = (f: (t: number) => { x: number; y: number }) => {
      let worst = 0;
      let prev = f(1000);
      for (let t = 1033; t <= 1000 + 59 * 33; t += 33) {
        const c = f(t);
        worst = Math.max(worst, Math.hypot(c.x - prev.x, c.y - prev.y));
        prev = c;
      }
      return worst;
    };
    const raw = step((t) => {
      const i = Math.round((t - 1000) / 33);
      return { x: (ev[i] as { x: number }).x, y: (ev[i] as { y: number }).y };
    });
    expect(step((t) => cursorAtSmooth(ev, t)!)).toBeLessThan(raw * 0.7);
  });
});

describe('pressAt', () => {
  const ev = [click(1000, 5, 5)];
  it('is 1 away from clicks, 0.8 at 80 ms, back to 1 at 240 ms', () => {
    expect(pressAt(ev, 900)).toBe(1);
    expect(pressAt(ev, 1000)).toBe(1);
    expect(pressAt(ev, 1080)).toBeCloseTo(0.8, 6);
    expect(pressAt(ev, 1240)).toBe(1);
    expect(pressAt(ev, 1500)).toBe(1);
  });
});
