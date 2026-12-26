import { ipcMain, type App, type BaseWindow, WebContentsView } from 'electron';
import { RECORDER_DEFAULTS, type RecorderConfig } from './config';
import type { Cdp } from './dom/domRecorder';
import type { RawPageEvent } from './eventLog';

export interface FrameSource {
  start(): Promise<void>;
  stop(): Promise<void>;
  onFrame(cb: (epochMs: number, jpeg: Buffer) => void): void;
}

export interface PageEventSource {
  onEvent(cb: (e: RawPageEvent) => void): void;
}

export type Notice = {
  kind: 'popup-redirected' | 'popup-blocked' | 'sso-blocked' | 'window-hidden';
  message: string;
};

export const SSO_MESSAGE =
  'Google sign-in does not work in embedded browsers. Use an email login, or sign in to the site another way.';

/** Must run before the app is ready: without these a covered or unfocused window produces no frames (see the capture spike). */
export function applyRecorderSwitches(app: App, config: RecorderConfig = RECORDER_DEFAULTS): void {
  for (const sw of config.electronSwitches) app.commandLine.appendSwitch(sw);
}

type Rect = { x: number; y: number; width: number; height: number };

export class BrowserSession implements FrameSource, PageEventSource {
  readonly view: WebContentsView;
  /** The recorded viewport is exactly the on-screen view (even numbers, 1:1). Frames, clicks and boxes all share it. */
  readonly viewport: { width: number; height: number };
  /** Kept for callers that convert CSS pixels to input pixels; always 1 because the view is not scaled. */
  readonly scale = 1;
  private frameCb: ((epochMs: number, jpeg: Buffer) => void) | null = null;
  private eventCb: ((e: RawPageEvent) => void) | null = null;
  private navCb: ((url: string, epochMs: number) => void) | null = null;
  private noticeCb: ((n: Notice) => void) | null = null;
  private screencasting = false;
  private readonly cdpListeners = new Set<(method: string, params: any) => void>();
  private readonly offsetCache = new Map<string, { at: number; x: number; y: number }>();
  private readonly onRecEvent: (e: Electron.IpcMainEvent, raw: RawPageEvent) => void;
  private readonly onDbgMessage: (e: unknown, method: string, params: any) => void;

  constructor(
    private readonly win: BaseWindow,
    private readonly opts: { preloadPath: string; bounds: Rect; config?: RecorderConfig },
  ) {
    const config = opts.config ?? RECORDER_DEFAULTS;
    this.view = new WebContentsView({
      webPreferences: {
        partition: config.partition,
        preload: opts.preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: config.iframeStrategy === 'subframe-preload',
        backgroundThrottling: false,
      },
    });
    const even = (n: number) => Math.max(2, Math.floor(n / 2) * 2);
    this.viewport = { width: even(opts.bounds.width), height: even(opts.bounds.height) };
    win.contentView.addChildView(this.view);
    this.view.setBounds(opts.bounds);

    const wc = this.view.webContents;
    wc.setBackgroundThrottling(false);
    const ses = wc.session;
    ses.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
    ses.setPermissionCheckHandler(() => false);
    wc.setWindowOpenHandler(({ url }) => {
      if (!url || url.startsWith('about:')) {
        // sign-in and payment pages often open an empty window first and fill it in later; loading it here would blank the demo page
        this.noticeCb?.({
          kind: 'popup-blocked',
          message: 'A page tried to open an empty window (often a sign-in or payment step). It was blocked so your page stays put.',
        });
        return { action: 'deny' };
      }
      this.noticeCb?.({ kind: 'popup-redirected', message: `A page tried to open a new window; opened here instead: ${url}` });
      void wc.loadURL(url);
      return { action: 'deny' };
    });
    const checkSso = (url: string) => {
      try {
        if (new URL(url).hostname === 'accounts.google.com') this.noticeCb?.({ kind: 'sso-blocked', message: SSO_MESSAGE });
      } catch {
        /* not a URL */
      }
    };
    wc.on('will-navigate', (e: unknown, url?: string) => checkSso(url ?? (e as { url: string }).url));
    wc.on('did-navigate', (_e, url) => {
      checkSso(url);
      this.navCb?.(url, Date.now());
    });
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) this.navCb?.(url, Date.now());
    });

    this.onRecEvent = (e, raw) => {
      if (e.sender === wc) void this.handleRaw(raw, e.senderFrame);
    };
    ipcMain.on('rec:event', this.onRecEvent);

    // registered once for the life of the session (a listener per start() made every later recording write each frame again)
    this.onDbgMessage = (_e, method, params) => {
      for (const cb of [...this.cdpListeners]) cb(method, params);
      if (method === 'Page.screencastFrame') {
        // acknowledge first, or Chromium stops sending frames
        void this.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
        if (this.screencasting) this.frameCb?.(params.metadata.timestamp * 1000, Buffer.from(params.data, 'base64'));
      } else if (method === 'Page.screencastVisibilityChanged' && params.visible === false && this.screencasting) {
        this.noticeCb?.({ kind: 'window-hidden', message: 'Keep the AI Editor window visible while recording, or the video may miss moments.' });
      }
    };
    wc.debugger.on('message', this.onDbgMessage);
  }

  onFrame(cb: (epochMs: number, jpeg: Buffer) => void): void {
    this.frameCb = cb;
  }
  onEvent(cb: (e: RawPageEvent) => void): void {
    this.eventCb = cb;
  }
  onNavigate(cb: (url: string, epochMs: number) => void): void {
    this.navCb = cb;
  }
  onNotice(cb: (n: Notice) => void): void {
    this.noticeCb = cb;
  }

  get webContents(): Electron.WebContents {
    return this.view.webContents;
  }

  async loadURL(url: string): Promise<void> {
    await this.view.webContents.loadURL(url);
  }
  goBack(): void {
    this.view.webContents.navigationHistory.goBack();
  }
  goForward(): void {
    this.view.webContents.navigationHistory.goForward();
  }
  reload(): void {
    this.view.webContents.reload();
  }

  /** DevTools command that fails loudly instead of hanging (a view with no committed page never answers). */
  private send(method: string, params: Record<string, unknown> = {}, timeoutMs = 8000): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`the browser did not answer "${method}" within ${timeoutMs / 1000} s`)), timeoutMs);
      this.view.webContents.debugger.sendCommand(method, params).then(
        (r) => {
          clearTimeout(timer);
          resolve(r);
        },
        (e) => {
          clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  /** DevTools only answers once the view has committed a first page (found by the harness; see the Task 9 ledger note). */
  private async ensureAttached(): Promise<void> {
    const dbg = this.view.webContents.debugger;
    if (!this.view.webContents.getURL()) await this.view.webContents.loadURL('about:blank');
    if (!dbg.isAttached()) dbg.attach('1.3');
  }

  /** The browser's DevTools connection, for recorders that need more than the screencast (the DOM recorder). */
  readonly cdp: Cdp = {
    send: async (method, params = {}) => {
      await this.ensureAttached();
      return this.send(method, params);
    },
    on: (cb) => {
      this.cdpListeners.add(cb);
      return () => void this.cdpListeners.delete(cb);
    },
  };

  async start(): Promise<void> {
    const config = this.opts.config ?? RECORDER_DEFAULTS;
    await this.ensureAttached();
    await this.send('Page.enable');
    const { width, height } = this.viewport;
    // the view stays at its CSS size (clicks and boxes are logged in CSS pixels) but is captured at captureScale device
    // pixels per CSS pixel; no `scale`: a scaled view makes the screencast contain the shrunken page
    const k = config.captureScale;
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: k, mobile: false });
    await this.send('Page.startScreencast', {
      format: 'jpeg',
      quality: config.jpegQuality,
      maxWidth: width * k,
      maxHeight: height * k,
      everyNthFrame: config.screencastEveryNthFrame,
    });
    this.screencasting = true;
    // a page that never changes sends no frames, so take one explicitly
    await this.captureNow();
  }

  /** One frame on demand (the start of a recording, and the last state of the page). */
  async captureNow(): Promise<void> {
    const config = this.opts.config ?? RECORDER_DEFAULTS;
    const shot = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: config.jpegQuality });
    this.frameCb?.(Date.now(), Buffer.from(shot.data, 'base64'));
  }

  async stop(): Promise<void> {
    if (!this.screencasting) return;
    this.screencasting = false;
    try {
      await this.captureNow();
      await this.send('Page.stopScreencast');
    } catch {
      /* page already gone */
    }
  }

  /** Turns a sub-frame event (frame-relative coordinates) into viewport coordinates. */
  private async handleRaw(raw: RawPageEvent, senderFrame: Electron.WebFrameMain | null): Promise<void> {
    const wc = this.view.webContents;
    // main frame vs sub-frame is decided by who sent the event, not by comparing URLs: a pushState or hash change
    // alters the page URL after the preload captured it
    const isTop = !senderFrame || senderFrame.frameTreeNodeId === wc.mainFrame.frameTreeNodeId;
    if (isTop) {
      this.eventCb?.(raw);
      return;
    }
    const needsPrecise = raw.type === 'click' || raw.type === 'type-start';
    const off = await this.frameOffset(senderFrame.url, needsPrecise);
    if (!off) {
      // could not find where the frame sits: keep what does not need coordinates, and keep clicks without a box
      if (raw.type === 'click' || raw.type === 'type-start') this.eventCb?.({ ...raw, box: null });
      else if (raw.type !== 'move') this.eventCb?.(raw);
      return;
    }
    const shifted = { ...raw } as Record<string, unknown>;
    if ('x' in raw && 'y' in raw) {
      shifted.x = (raw as { x: number }).x + off.x;
      shifted.y = (raw as { y: number }).y + off.y;
    }
    const box = (raw as { box?: { x: number; y: number; w: number; h: number } | null }).box;
    if (box) shifted.box = { ...box, x: box.x + off.x, y: box.y + off.y };
    this.eventCb?.(shifted as RawPageEvent);
  }

  private async frameOffset(frameUrl: string, fresh: boolean): Promise<{ x: number; y: number } | null> {
    const cached = this.offsetCache.get(frameUrl);
    if (cached && (!fresh || Date.now() - cached.at < 300)) return cached;
    try {
      const { frameTree } = await this.send('Page.getFrameTree');
      const found = findFrame(frameTree, frameUrl);
      if (!found) return null;
      await this.send('DOM.enable');
      await this.send('DOM.getDocument', { depth: 0 });
      const owner = await this.send('DOM.getFrameOwner', { frameId: found.frame.id });
      const model = await this.send('DOM.getBoxModel', { backendNodeId: owner.backendNodeId });
      const [x, y] = model.model.content as number[];
      const off = { at: Date.now(), x, y };
      this.offsetCache.set(frameUrl, off);
      return off;
    } catch {
      return null;
    }
  }

  dispose(): void {
    ipcMain.off('rec:event', this.onRecEvent);
    const wc = this.view.webContents;
    try {
      wc.debugger.off('message', this.onDbgMessage);
      if (wc.debugger.isAttached()) wc.debugger.detach();
    } catch {
      /* ignore */
    }
    this.win.contentView.removeChildView(this.view);
    if (!wc.isDestroyed()) wc.close();
  }
}

interface FrameNode {
  frame: { id: string; url: string };
  childFrames?: FrameNode[];
}
function findFrame(node: FrameNode, url: string): FrameNode | null {
  for (const child of node.childFrames ?? []) {
    if (child.frame.url === url) return child;
    const deeper = findFrame(child, url);
    if (deeper) return deeper;
  }
  return null;
}
