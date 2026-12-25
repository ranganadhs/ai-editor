import { describe, expect, it } from 'vitest';
import { MoveThrottle, ScrollAggregator, TypingTracker } from '../../src/recorder/events/tracking';

const target = { box: { x: 1, y: 2, w: 3, h: 4 }, selector: 'input#name' };

describe('MoveThrottle', () => {
  it('accepts at most one move per 33 ms', () => {
    const m = new MoveThrottle();
    expect([m.accept(0, 1, 1), m.accept(10, 2, 2), m.accept(33, 3, 3), m.accept(40, 4, 4), m.accept(70, 5, 5)]).toEqual([
      true,
      false,
      true,
      false,
      true,
    ]);
  });
});

describe('TypingTracker', () => {
  it('emits type-start once for a burst and type-end after 1500 ms idle, at the last input time', () => {
    const t = new TypingTracker();
    expect(t.onInput(1000, target)).toEqual([{ t: 1000, type: 'type-start', box: target.box, selector: target.selector }]);
    expect(t.onInput(1200, target)).toEqual([]);
    expect(t.tick(2600)).toEqual([]);
    expect(t.tick(2800)).toEqual([{ t: 1200, type: 'type-end' }]);
    expect(t.tick(9000)).toEqual([]);
  });

  it('emits type-end on blur and starts a new session on the next input', () => {
    const t = new TypingTracker();
    t.onInput(1000, target);
    t.onInput(1100, target);
    expect(t.onBlur(1500)).toEqual([{ t: 1500, type: 'type-end' }]);
    expect(t.onBlur(1600)).toEqual([]);
    expect(t.onInput(5000, target)).toHaveLength(1);
  });

  it('an input after idle ends the old session first, then starts a new one', () => {
    const t = new TypingTracker();
    t.onInput(1000, target);
    expect(t.onInput(4000, target)).toEqual([
      { t: 1000, type: 'type-end' },
      { t: 4000, type: 'type-start', box: target.box, selector: target.selector },
    ]);
  });
});

describe('ScrollAggregator', () => {
  it('sums dy inside a 100 ms window into one event and starts a new window after', () => {
    const s = new ScrollAggregator();
    expect(s.onScroll(1000, 10)).toBeNull();
    expect(s.onScroll(1050, 20)).toBeNull();
    expect(s.onScroll(1120, 5)).toEqual({ t: 1000, type: 'scroll', dy: 30 });
    expect(s.flush(2000)).toEqual({ t: 1120, type: 'scroll', dy: 5 });
    expect(s.flush(2100)).toBeNull();
  });

  it('flush does not emit before the window has elapsed', () => {
    const s = new ScrollAggregator();
    s.onScroll(1000, 7);
    expect(s.flush(1050)).toBeNull();
    expect(s.flush(1100)).toEqual({ t: 1000, type: 'scroll', dy: 7 });
  });
});
