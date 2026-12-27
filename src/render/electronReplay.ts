import { BrowserWindow, session as electronSession } from 'electron';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AssetIndexSchema, readDomEvents, type AssetIndex, type DomLine, type DomSession } from '../project/dom';
import { bundleFile } from './bundlePath';
import type { DomFrameRequest, ReplayBackend } from './domFrames';

interface Replay {
  win: BrowserWindow;
  /** rrweb time of the recording's t=0, minus the first event's time: offset = srcMs + this. */
  epochMinusFirst: number;
  /** Offset (ms after the first event) of the full snapshot: nothing can be drawn before it. */
  snapshotOffset: number;
  dsf: number | null;
}

const MIME: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const CAPTURE_TIMEOUT_MS = 15_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Draws pages from a DOM recording: one hidden window per page session runs rrweb's replayer, serves every request
 * from the saved assets (nothing reaches the network or the disk), and screenshots the camera region at any scale.
 */
export class ElectronReplayBackend implements ReplayBackend {
  /** URLs answered from the saved assets, and URLs refused because they were never saved (for tests and the job log). */
  readonly served: string[] = [];
  readonly blocked: string[] = [];
  private readonly windows = new Map<string, Promise<Replay>>();
  private index: AssetIndex | null = null;

  /** How many replay windows were ever opened (zero when no shot needed the replay). */
  get windowCount(): number {
    return this.windows.size;
  }

  constructor(
    private readonly dom: { dir: string; sessions: DomSession[] },
    private readonly viewport: { width: number; height: number },
    private readonly bundleDir: string,
    private readonly log: (line: string) => void = () => {},
  ) {}

  private async assets(): Promise<AssetIndex> {
    if (!this.index) {
      try {
        this.index = AssetIndexSchema.parse(JSON.parse(await readFile(join(this.dom.dir, 'assets.json'), 'utf8')));
      } catch {
        this.index = {};
      }
    }
    return this.index;
  }

  private open(sessionId: string): Promise<Replay> {
    let p = this.windows.get(sessionId);
    if (!p) {
      p = this.create(sessionId);
      this.windows.set(sessionId, p);
      p.catch(() => this.windows.delete(sessionId)); // a failed open can be tried again
    }
    return p;
  }

  private async create(sessionId: string): Promise<Replay> {
    const lines = await readDomEvents(join(this.dom.dir, 'events.jsonl'), sessionId);
    if (lines.length < 2) throw new Error(`page session ${sessionId} has too few events to replay`);
    const index = await this.assets();
    const bundleUrl = pathToFileURL(this.bundleDir).href + '/';

    const ses = electronSession.fromPartition(`ai-editor-replay-${sessionId}-${Date.now()}`);
    const answer = async (request: Request): Promise<Response> => {
      const url = request.url;
      if (url.startsWith(bundleUrl)) {
        let name = '';
        try {
          name = decodeURIComponent(url.slice(bundleUrl.length).split(/[?#]/)[0]);
        } catch {
          /* an undecodable name is refused below */
        }
        const file = bundleFile(this.bundleDir, name);
        const body = file ? await readFile(file).catch(() => null) : null;
        return body ? new Response(body, { headers: { 'content-type': MIME[extname(name)] ?? 'application/octet-stream' } }) : new Response('not found', { status: 404 });
      }
      const entry = index[url.split('#')[0]];
      if (entry) {
        const body = await readFile(join(this.dom.dir, 'assets', entry.file)).catch(() => null);
        if (body) {
          this.served.push(url);
          return new Response(body, { headers: { 'content-type': entry.mime } });
        }
      }
      this.blocked.push(url);
      return new Response('not recorded', { status: 404 });
    };
    for (const scheme of ['http', 'https', 'file']) ses.protocol.handle(scheme, answer);

    const win = new BrowserWindow({
      show: false,
      width: this.viewport.width,
      height: this.viewport.height,
      useContentSize: true,
      webPreferences: { session: ses, backgroundThrottling: false, contextIsolation: true },
    });
    win.webContents.debugger.attach('1.3');
    await win.loadURL(bundleUrl + 'replay.html');
    await win.webContents.executeJavaScript(`window.__replay.init(${JSON.stringify(lines.map((l: DomLine) => l.e))}, ${JSON.stringify(Object.keys(index))})`);

    const last = lines[lines.length - 1];
    const epoch = last.e.timestamp - last.t; // rrweb (wall clock) time of the recording's t = 0
    const snapshot = lines.find((l) => l.e.type === 2);
    if (!snapshot) throw new Error(`page session ${sessionId} has no full snapshot to replay`);
    return { win, epochMinusFirst: epoch - lines[0].e.timestamp, snapshotOffset: snapshot.e.timestamp - lines[0].e.timestamp, dsf: null };
  }

  async capture(req: DomFrameRequest): Promise<Buffer> {
    return Promise.race([
      this.captureNow(req),
      sleep(CAPTURE_TIMEOUT_MS).then(() => {
        throw new Error(`replay of page session ${req.session} took longer than ${CAPTURE_TIMEOUT_MS / 1000} s`);
      }),
    ]);
  }

  private async captureNow(req: DomFrameRequest): Promise<Buffer> {
    const r = await this.open(req.session);
    const dbg = r.win.webContents.debugger;
    const dsf = req.outW / req.view.w;
    if (r.dsf !== dsf) {
      await dbg.sendCommand('Emulation.setDeviceMetricsOverride', { width: this.viewport.width, height: this.viewport.height, deviceScaleFactor: dsf, mobile: false });
      r.dsf = dsf;
    }
    const offset = req.srcMs + r.epochMinusFirst;
    // an unfinished or blank frame must not be mistaken for the page: refuse, and the caller uses the recorded video
    if (offset < r.snapshotOffset) throw new Error(`page session ${req.session}: ${req.srcMs} ms is before the page was first drawn`);
    const converged: boolean = await r.win.webContents.executeJavaScript(`window.__replay.seek(${offset})`);
    if (!converged) throw new Error(`page session ${req.session}: the replayed page did not settle at ${req.srcMs} ms`);
    const shot = await dbg.sendCommand('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 92,
      clip: { x: req.view.x, y: req.view.y, width: req.view.w, height: req.view.h, scale: 1 },
    });
    return Buffer.from(shot.data, 'base64');
  }

  /** Runs a script in a session's replay window (it can reach the replayed page through `__replay.doc()`); the hook for page edits. */
  async evaluate(sessionId: string, js: string): Promise<unknown> {
    const r = await this.open(sessionId);
    return r.win.webContents.executeJavaScript(js);
  }

  async close(): Promise<void> {
    for (const p of this.windows.values()) {
      const r = await p.catch(() => null);
      if (r && !r.win.isDestroyed()) {
        try {
          r.win.webContents.debugger.detach();
        } catch {
          /* already detached */
        }
        r.win.destroy();
      }
    }
    this.windows.clear();
  }
}
