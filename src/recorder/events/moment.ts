import type { RawPageEvent } from '../eventLog';

/** A captured event in plain words for the Record screen's "captured so far" list; null for noise (moves, scrolls). */
export function momentText(raw: RawPageEvent): string | null {
  switch (raw.type) {
    case 'click':
      return raw.text ? `Clicked "${raw.text}"` : 'Clicked';
    case 'type-start':
      return raw.selector ? `Typed into ${raw.selector}` : 'Started typing';
    case 'navigate':
      if (raw.url.startsWith('about:')) return null; // the blank page the browser starts on
      try {
        return `Opened ${new URL(raw.url).pathname || '/'}`;
      } catch {
        return `Opened ${raw.url}`;
      }
    default:
      return null;
  }
}
