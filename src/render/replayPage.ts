import { Replayer } from 'rrweb';

/** The page a hidden replay window loads: rebuilds a recorded page session and seeks it to a moment. */
interface Ev {
  type: number;
  timestamp: number;
  data: any;
}

declare global {
  interface Window {
    __replay: {
      /** `known`: the addresses that were saved with the recording (to choose between a page's responsive image candidates). */
      init(events: Ev[], known: string[]): void;
      /** Seeks to `offsetMs` after the first event and waits until the page has settled; false when it did not converge. */
      seek(offsetMs: number): Promise<boolean>;
      /** The replayed document (for edits applied before a frame is taken). */
      doc(): Document;
    };
  }
}

let replayer: Replayer;
let events: Ev[] = [];
let rootId: number | null = null;
let known = new Set<string>();

const raf = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

/** Where the page was scrolled at `offsetMs`: the last scroll of the document, else the snapshot's own offset. */
function expectedScroll(offsetMs: number): { x: number; y: number } | null {
  const at = events[0].timestamp + offsetMs;
  let found: { x: number; y: number } | null = null;
  for (const e of events) {
    if (e.timestamp > at) break;
    if (e.type === 2 && e.data?.initialOffset) found = { x: e.data.initialOffset.left ?? 0, y: e.data.initialOffset.top ?? 0 };
    else if (e.type === 3 && e.data?.source === 3 && e.data.id === rootId) found = { x: e.data.x ?? 0, y: e.data.y ?? 0 };
  }
  return found;
}

/**
 * A page picks one image from a `srcset` by the screen's pixel density, and the recording fetched only the one it needed
 * then. Replayed at another density the browser would ask for a candidate that was never saved: keep only saved ones.
 */
function pinSrcset(doc: Document): void {
  const saved = (url: string) => {
    try {
      return known.has(new URL(url, doc.baseURI).href);
    } catch {
      return false;
    }
  };
  for (const el of doc.querySelectorAll('img[srcset], source[srcset]')) {
    const candidates = [...el.getAttribute('srcset')!.matchAll(/\s*(\S+)(?:\s+([\d.]+[wx]))?\s*(?:,|$)/g)].map((m) => ({ url: m[1], descriptor: m[2] }));
    const keep = candidates.filter((c) => saved(c.url));
    if (!keep.length) continue; // nothing of it was saved: leave the page as it was
    if (el.tagName === 'IMG') {
      // the `src` attribute counts as a candidate too (the 1x one when the srcset has none), so it must be a saved image
      const img = el as HTMLImageElement;
      const src = img.getAttribute('src');
      if (!src || !saved(src)) {
        img.setAttribute('src', keep[keep.length - 1].url);
        img.removeAttribute('srcset');
        continue;
      }
    }
    if (keep.length !== candidates.length) el.setAttribute('srcset', keep.map((c) => (c.descriptor ? `${c.url} ${c.descriptor}` : c.url)).join(', '));
  }
}

async function settle(target: { x: number; y: number } | null): Promise<boolean> {
  const frame = replayer.iframe;
  const win = frame.contentWindow!;
  const doc = frame.contentDocument!;
  const deadline = performance.now() + 1500;
  for (;;) {
    // the page must exist at all before its fonts, images and scroll mean anything
    if (!doc.body || doc.body.childElementCount === 0) {
      if (performance.now() > deadline) return false;
      await raf();
      continue;
    }
    pinSrcset(doc); // the page may have been built a moment after the seek, and may have gained images since
    await doc.fonts.ready;
    await Promise.all([...doc.images].map((img) => (img.complete ? 0 : img.decode().catch(() => {}))));
    await raf();
    await raf();
    if (!target) return true;
    if (Math.abs(win.scrollX - target.x) < 1 && Math.abs(win.scrollY - target.y) < 1) return true;
    if (performance.now() > deadline) return false;
    win.scrollTo({ left: target.x, top: target.y, behavior: 'instant' as ScrollBehavior });
  }
}

window.__replay = {
  init(evs, urls) {
    events = evs;
    known = new Set(urls);
    rootId = (evs.find((e) => e.type === 2)?.data?.node?.id as number | undefined) ?? null;
    replayer = new Replayer(evs, { root: document.getElementById('root')!, mouseTail: false, showWarning: false, pauseAnimation: true });
  },
  async seek(offsetMs) {
    const at = Math.max(0, offsetMs);
    replayer.pause(at);
    return settle(expectedScroll(at));
  },
  doc: () => replayer.iframe.contentDocument!,
};
