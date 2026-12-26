import type { Api, Rect, RecorderStatus } from '../api';
import { normalizeUrl } from '../url';

/** What the controller needs from the recorder (the real `Recorder` satisfies this). */
export interface RecorderPort {
  start(opts: { name: string }): Promise<{ root: string }>;
  stop(): Promise<{ root: string; meta: { srcDurationMs: number }; warnings: string[] }>;
  abort(): Promise<void>;
  readonly status: { running: boolean; elapsedMs: number; counts: RecorderStatus['counts']; recent: RecorderStatus['recent'] };
}

/** What the controller needs from the recording browser view. */
export interface BrowserPort {
  readonly viewport: { width: number; height: number };
  loadURL(url: string): Promise<unknown>;
  goBack(): void;
  goForward(): void;
  reload(): void;
  show(bounds: Rect): void;
  hide(): void;
  onNotice(cb: (message: string) => void): void;
}

export interface RecordDeps {
  /** Builds the browser view and recorder. Called once, with the first bounds the Record screen reports. */
  createPorts(bounds: Rect): { recorder: RecorderPort; browser: BrowserPort };
  removeDir(path: string): Promise<void>;
}

type RecordApi = Api['record'];

/**
 * The recording side of the Api. The browser view is created lazily because the recorded picture is exactly the
 * on-screen view at 1:1, so its size is fixed by the first place the Record screen puts it.
 */
export class RecordController implements RecordApi {
  private ports: ReturnType<RecordDeps['createPorts']> | null = null;
  private root: string | null = null;
  private notice: string | null = null;

  constructor(private readonly deps: RecordDeps) {}

  /** True while a recording is in progress (used to keep the capture when the window is closed). */
  get recording(): boolean {
    return this.ports?.recorder.status.running ?? false;
  }

  private need() {
    if (!this.ports) throw new Error('Open the Record screen first.');
    return this.ports;
  }

  async setViewBounds(r: Rect | null): Promise<void> {
    if (!r) return this.ports?.browser.hide();
    if (!this.ports) {
      this.ports = this.deps.createPorts(r);
      this.ports.browser.onNotice((m) => (this.notice = m));
    }
    this.ports.browser.show(r);
  }

  async start(opts: { name: string; url: string }) {
    const { recorder, browser } = this.need();
    this.notice = null;
    const { root } = await recorder.start({ name: opts.name.trim() || 'Recording' });
    this.root = root;
    // loading the page after start() means the very first navigation is part of the recording
    let loadError: string | null = null;
    const url = normalizeUrl(opts.url);
    if (url) {
      try {
        await browser.loadURL(url);
      } catch (e) {
        // a redirect also raises ERR_ABORTED; a page that fails to load must not abort a recording that is running
        const msg = (e as Error).message;
        if (!/ERR_ABORTED/.test(msg)) loadError = `Could not load ${url}: ${msg.replace(/^.*?ERR_/, 'ERR_')}`;
      }
    }
    return { root, loadError };
  }

  async stop() {
    const { recorder } = this.need();
    const { root, meta, warnings } = await recorder.stop();
    this.root = null;
    return { root, srcDurationMs: meta.srcDurationMs, warnings };
  }

  async discard(): Promise<void> {
    if (!this.ports || !this.root) return;
    const root = this.root;
    this.root = null;
    await this.ports.recorder.abort();
    await this.deps.removeDir(root);
  }

  /** Closing the window mid-recording: keep what was captured so it can be recovered later. */
  async shutdown(): Promise<void> {
    await this.ports?.recorder.abort();
  }

  async status(): Promise<RecorderStatus> {
    const p = this.ports;
    if (!p) return { running: false, elapsedMs: 0, counts: { clicks: 0, typing: 0, pages: 0 }, viewport: { width: 0, height: 0 }, recent: [], notice: null };
    return { ...p.recorder.status, viewport: p.browser.viewport, notice: this.notice };
  }

  async go(url: string) {
    await this.need().browser.loadURL(normalizeUrl(url));
  }
  async back() {
    this.need().browser.goBack();
  }
  async forward() {
    this.need().browser.goForward();
  }
  async reload() {
    this.need().browser.reload();
  }
}
