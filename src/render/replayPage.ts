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
      init(events: Ev[]): void;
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
  init(evs) {
    events = evs;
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
