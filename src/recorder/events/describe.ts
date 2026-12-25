import type { Box } from '../../project/types';

export interface TargetInfo {
  box: Box | null;
  selector: string | null;
  text: string | null;
}

type RectLike = { x: number; y: number; width: number; height: number };
const MAX_TEXT = 60;

function selectorFor(el: Element): string {
  const tag = el.tagName.toLowerCase();
  if (el.id) return `${tag}#${el.id}`;
  const first = el.classList.item(0);
  return first ? `${tag}.${first}` : tag;
}

function textFor(el: Element): string | null {
  const own = ((el as HTMLElement).innerText ?? el.textContent ?? '').replace(/\s+/g, ' ').trim();
  // never read an input's value: it may hold something private
  const raw = own || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '';
  const text = raw.trim();
  return text ? text.slice(0, MAX_TEXT) : null;
}

/** Describes the element an event hit; `rect` lets callers pass a frame-adjusted rectangle. */
export function describeTarget(el: Element, rect?: RectLike): TargetInfo {
  const r = rect ?? el.getBoundingClientRect();
  const box: Box | null = r.width > 0 && r.height > 0 ? { x: r.x, y: r.y, w: r.width, h: r.height } : null;
  return { box, selector: selectorFor(el), text: textFor(el) };
}
