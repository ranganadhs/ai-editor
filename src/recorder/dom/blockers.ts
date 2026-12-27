export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BlockerReport {
  /** Why this page cannot be replayed faithfully (stable ids); empty means it can. */
  reasons: string[];
  /** Absolute URLs of images that are in view and at least 32x32 CSS px: a missing one would be noticed. */
  visibleImageUrls: string[];
}

const BIG = 64;
const IMAGE_MIN = 32;

/** Marks a host whose shadow root is closed (the page script wraps `attachShadow` to set it); rrweb cannot see inside. */
export const CLOSED_SHADOW_ATTR = 'data-ai-editor-closed-shadow';

const defaultRect = (el: Element): Rect => el.getBoundingClientRect();

/**
 * Looks at one loaded page for things the DOM replay cannot reproduce. Only content that is in view and big enough
 * to be noticed counts: hidden analytics or chat frames must not push every real site onto the slow pixel path.
 */
export function findReplayBlockers(
  doc: Document,
  view: { width: number; height: number },
  rectOf: (el: Element) => Rect = defaultRect,
): BlockerReport {
  const reasons = new Set<string>();
  const inView = (r: Rect) => r.x < view.width && r.y < view.height && r.x + r.width > 0 && r.y + r.height > 0;
  const bigVisible = (el: Element) => {
    const r = rectOf(el);
    return r.width >= BIG && r.height >= BIG && inView(r);
  };

  for (const el of doc.querySelectorAll('canvas')) if (bigVisible(el)) reasons.add('canvas');

  for (const el of doc.querySelectorAll('iframe')) {
    if (!bigVisible(el)) continue;
    try {
      const src = el.getAttribute('src');
      if (src && new URL(src, doc.baseURI).origin !== new URL(doc.baseURI).origin) reasons.add('iframe-cross-origin');
    } catch {
      /* unparsable src: treat as same-origin */
    }
  }

  for (const el of doc.querySelectorAll('video, audio')) {
    const hasSource = el.hasAttribute('src') || el.querySelector('source[src]') !== null;
    if (hasSource && bigVisible(el)) reasons.add('media');
  }

  const visibleImageUrls: string[] = [];
  for (const el of doc.querySelectorAll('img')) {
    const r = rectOf(el);
    if (r.width < IMAGE_MIN || r.height < IMAGE_MIN || !inView(r)) continue;
    const url = (el as HTMLImageElement).currentSrc || el.getAttribute('src') || '';
    if (!url) continue;
    if (url.startsWith('blob:')) reasons.add('blob-image');
    else visibleImageUrls.push(new URL(url, doc.baseURI).href);
  }

  if (doc.querySelector(`[${CLOSED_SHADOW_ATTR}]`)) reasons.add('closed-shadow-root');

  return { reasons: [...reasons].sort(), visibleImageUrls: [...new Set(visibleImageUrls)] };
}
