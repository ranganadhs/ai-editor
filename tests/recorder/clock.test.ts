import { describe, expect, it } from 'vitest';
import { RecordingClock } from '../../src/recorder/clock';

describe('RecordingClock', () => {
  it('toT returns ms since start', () => {
    const c = new RecordingClock();
    c.start(1_000_000);
    expect(c.toT(1_000_250)).toBe(250);
    expect(c.started).toBe(true);
  });

  it('toT clamps events just before start to 0, while rawT keeps the sign', () => {
    const c = new RecordingClock();
    c.start(1_000_000);
    expect(c.toT(999_980)).toBe(0);
    expect(c.rawT(999_980)).toBe(-20);
  });

  it('applies the configured skew correction', () => {
    const c = new RecordingClock(30);
    c.start(1_000_000);
    expect(c.toT(1_000_100)).toBe(70);
  });

  it('toT throws a clear error before start', () => {
    expect(() => new RecordingClock().toT(5)).toThrow(/not started/i);
  });
});
