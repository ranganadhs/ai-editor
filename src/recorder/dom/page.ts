import { record } from 'rrweb';
import { CLOSED_SHADOW_ATTR, findReplayBlockers } from './blockers';

/**
 * Runs inside every page the embedded browser loads (injected through DevTools before the page's own scripts).
 * It records the page with rrweb and reports to the recorder through the `__aiEditorDom` binding.
 */
declare global {
  interface Window {
    __aiEditorDom?: (json: string) => void;
    __aiEditorDomOptions?: { maskSelectors?: string[] };
    __aiEditorDomStarted?: boolean;
  }
}

function start(): void {
  const send = window.__aiEditorDom;
  if (typeof send !== 'function' || window.__aiEditorDomStarted) return;
  window.__aiEditorDomStarted = true;
  const session = Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('');
  const post = (msg: Record<string, unknown>) => {
    try {
      send(JSON.stringify({ ...msg, session }));
    } catch {
      /* the recorder went away */
    }
  };

  // rrweb cannot see inside a closed shadow root: mark its host so the blocker report can say so
  const attach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init: ShadowRootInit) {
    if (init.mode === 'closed') this.setAttribute(CLOSED_SHADOW_ATTR, '');
    return attach.call(this, init);
  };

  post({ k: 'start', url: location.href, epochMs: Date.now() });

  let batch: unknown[] = [];
  const flush = () => {
    if (!batch.length) return;
    const events = batch;
    batch = [];
    post({ k: 'events', events });
  };
  const timer = setInterval(flush, 250);

  const masks = window.__aiEditorDomOptions?.maskSelectors?.filter(Boolean) ?? [];
  try {
    record({
      emit(event) {
        batch.push(event);
        if (batch.length >= 50) flush();
      },
      collectFonts: true,
      inlineStylesheet: true,
      ...(masks.length ? { maskTextSelector: masks.join(',') } : {}),
      errorHandler: (e) => {
        post({ k: 'error', message: String((e as Error)?.message ?? e) });
        return true;
      },
    });
  } catch (e) {
    post({ k: 'error', message: String((e as Error)?.message ?? e) });
  }

  const blockers = () => {
    const r = findReplayBlockers(document, { width: window.innerWidth, height: window.innerHeight });
    post({ k: 'blockers', reasons: r.reasons, visibleImageUrls: r.visibleImageUrls });
  };
  const afterLoad = () => setTimeout(blockers, 1000);
  if (document.readyState === 'complete') afterLoad();
  else window.addEventListener('load', afterLoad, { once: true });
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    flush();
    blockers();
  });
}

// iframes are recorded by the top page's rrweb; running again inside them would mix sessions
if (window.top === window) start();
