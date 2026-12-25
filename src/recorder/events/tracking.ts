import type { Box, RecEvent } from '../../project/types';

export class MoveThrottle {
  private last = -Infinity;
  constructor(private readonly minIntervalMs = 33) {}

  accept(t: number, _x: number, _y: number): boolean {
    if (t - this.last < this.minIntervalMs) return false;
    this.last = t;
    return true;
  }
}

export class TypingTracker {
  private active = false;
  private lastInput = 0;
  constructor(private readonly idleMs = 1500) {}

  onInput(t: number, target: { box: Box | null; selector: string | null }): RecEvent[] {
    const out: RecEvent[] = [];
    if (this.active && t - this.lastInput >= this.idleMs) {
      out.push({ t: this.lastInput, type: 'type-end' });
      this.active = false;
    }
    if (!this.active) {
      out.push({ t, type: 'type-start', box: target.box, selector: target.selector });
      this.active = true;
    }
    this.lastInput = t;
    return out;
  }

  onBlur(t: number): RecEvent[] {
    if (!this.active) return [];
    this.active = false;
    return [{ t, type: 'type-end' }];
  }

  tick(t: number): RecEvent[] {
    if (this.active && t - this.lastInput >= this.idleMs) {
      this.active = false;
      return [{ t: this.lastInput, type: 'type-end' }];
    }
    return [];
  }
}

export class ScrollAggregator {
  private start: number | null = null;
  private dy = 0;
  constructor(private readonly windowMs = 100) {}

  onScroll(t: number, dy: number): RecEvent | null {
    let emitted: RecEvent | null = null;
    if (this.start !== null && t - this.start >= this.windowMs) emitted = this.take();
    if (this.start === null) this.start = t;
    this.dy += dy;
    return emitted;
  }

  flush(t: number): RecEvent | null {
    if (this.start !== null && t - this.start >= this.windowMs) return this.take();
    return null;
  }

  private take(): RecEvent {
    const e: RecEvent = { t: this.start as number, type: 'scroll', dy: this.dy };
    this.start = null;
    this.dy = 0;
    return e;
  }
}
