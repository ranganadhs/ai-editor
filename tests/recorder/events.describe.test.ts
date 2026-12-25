// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { describeTarget } from '../../src/recorder/events/describe';

function el(html: string): Element {
  document.body.innerHTML = html;
  return document.body.firstElementChild!;
}

describe('describeTarget', () => {
  it('builds a tag#id selector and trims text to 60 chars', () => {
    const t = describeTarget(el(`<button id="add">${'x'.repeat(80)}</button>`), { x: 1, y: 2, width: 3, height: 4 });
    expect(t.selector).toBe('button#add');
    expect(t.text).toHaveLength(60);
  });

  it('uses tag.firstClass when there is no id, and the bare tag otherwise', () => {
    expect(describeTarget(el('<div class="card big">hi</div>'), { x: 0, y: 0, width: 1, height: 1 }).selector).toBe('div.card');
    expect(describeTarget(el('<span>hi</span>'), { x: 0, y: 0, width: 1, height: 1 }).selector).toBe('span');
  });

  it('uses aria-label when there is no text', () => {
    const t = describeTarget(el('<button aria-label="Close dialog"></button>'), { x: 0, y: 0, width: 1, height: 1 });
    expect(t.text).toBe('Close dialog');
  });

  it('falls back to the placeholder for an input', () => {
    const t = describeTarget(el('<input placeholder="Customer name">'), { x: 0, y: 0, width: 1, height: 1 });
    expect(t.text).toBe('Customer name');
  });

  it('returns text null when the element has nothing readable', () => {
    expect(describeTarget(el('<div></div>'), { x: 0, y: 0, width: 1, height: 1 }).text).toBeNull();
  });

  it('uses the supplied rect over getBoundingClientRect', () => {
    const t = describeTarget(el('<button>go</button>'), { x: 10, y: 20, width: 100, height: 40 });
    expect(t.box).toEqual({ x: 10, y: 20, w: 100, h: 40 });
  });

  it('returns box null for a zero-size element but still describes it', () => {
    const t = describeTarget(el('<canvas id="c"></canvas>'));
    expect(t.box).toBeNull();
    expect(t.selector).toBe('canvas#c');
  });
});
