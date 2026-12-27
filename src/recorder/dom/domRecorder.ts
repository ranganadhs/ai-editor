import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DomLine, DomSession } from '../../project/dom';
import type { RecordingClock } from '../clock';
import { AssetStore, sessionReplayable, type MissingAsset } from './assets';

/** The slice of the browser's DevTools connection the recorder needs (so tests can fake it). */
export interface Cdp {
  send(method: string, params?: Record<string, unknown>): Promise<any>;
  /** Subscribes to browser events; returns an unsubscribe function. */
  on(cb: (method: string, params: any) => void): () => void;
}

export interface DomSummary {
  sessions: DomSession[];
  eventCount: number;
  /** True when at least one page session can be replayed. */
  replayable: boolean;
}

export interface DomCapture {
  start(ctx: { dir: string; clock: RecordingClock }): Promise<void>;
  stop(): Promise<DomSummary>;
}

export interface DomRecorderOptions {
  /** The bundled page script (dist/recorder/dom-page.js). */
  pageScript: string;
  /** Selectors whose text rrweb must mask at capture time (a hook for the privacy tools; empty by default). */
  maskSelectors?: string[];
  /** Caps for saved page assets (defaults 10 MB each, 500 MB in all). */
  maxAssetBytes?: number;
  maxTotalAssetBytes?: number;
  flushIntervalMs?: number;
  now?: () => number;
}

const BINDING = '__aiEditorDom';

interface OpenSession extends DomSession {
  error: boolean;
  blockers: Set<string>;
  visibleImageUrls: Set<string>;
  /** A full snapshot arrived: without one the page cannot be rebuilt at all. */
  hasSnapshot: boolean;
}

export class DomRecorder implements DomCapture {
  private dir = '';
  private clock!: RecordingClock;
  private off: (() => void) | null = null;
  private timer: NodeJS.Timeout | null = null;
  private buffer: string[] = [];
  private chain: Promise<void> = Promise.resolve();
  private sessions = new Map<string, OpenSession>();
  private order: OpenSession[] = [];
  private eventCount = 0;
  private running = false;
  private assets: AssetStore | null = null;
  private scriptId: string | null = null;
  /** Events could not be written: the saved page is incomplete, so no session can be trusted. */
  private writeFailed = false;

  constructor(
    private readonly cdp: Cdp,
    private readonly opts: DomRecorderOptions,
  ) {}

  async start(ctx: { dir: string; clock: RecordingClock }): Promise<void> {
    this.dir = ctx.dir;
    this.clock = ctx.clock;
    // the same recorder serves several recordings: start from nothing
    this.sessions = new Map();
    this.order = [];
    this.buffer = [];
    this.eventCount = 0;
    this.scriptId = null;
    this.writeFailed = false;
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, 'events.jsonl'), '');
    this.running = true;
    this.off = this.cdp.on((method, params) => {
      if (method === 'Runtime.bindingCalled' && params?.name === BINDING) this.onMessage(String(params.payload));
    });
    this.assets = new AssetStore(
      this.cdp,
      join(this.dir, 'assets'),
      { maxAssetBytes: this.opts.maxAssetBytes ?? 10_000_000, maxTotalBytes: this.opts.maxTotalAssetBytes ?? 500_000_000 },
      () => this.order[this.order.length - 1]?.id ?? null,
    );
    await this.assets.attach();
    this.timer = setInterval(() => void this.flush(), this.opts.flushIntervalMs ?? 1000);
    this.timer.unref?.();
    await this.cdp.send('Page.enable');
    await this.cdp.send('Runtime.enable');
    await this.cdp.send('Runtime.addBinding', { name: BINDING });
    const preamble = `window.__aiEditorDomOptions=${JSON.stringify({ maskSelectors: this.opts.maskSelectors ?? [] })};`;
    const added = await this.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: preamble + this.opts.pageScript });
    this.scriptId = added?.identifier ?? null;
  }

  private open(id: string, url: string, startMs: number): OpenSession {
    const prev = this.order[this.order.length - 1];
    if (prev) prev.endMs = startMs;
    const s: OpenSession = { id, url, startMs, endMs: startMs, replayable: true, reasons: [], error: false, blockers: new Set(), visibleImageUrls: new Set(), hasSnapshot: false };
    this.sessions.set(id, s);
    this.order.push(s);
    return s;
  }

  private onMessage(payload: string): void {
    if (!this.running) return;
    let msg: any;
    try {
      msg = JSON.parse(payload);
    } catch {
      return;
    }
    const id = String(msg.session);
    if (msg.k === 'start') {
      if (!this.sessions.has(id)) this.open(id, String(msg.url), this.clock.toT(Number(msg.epochMs)));
      return;
    }
    if (msg.k === 'events') {
      const events = Array.isArray(msg.events) ? msg.events : [];
      if (!events.length) return;
      if (!this.sessions.has(id)) this.open(id, '', this.clock.toT(events[0].timestamp));
      for (const e of events) {
        if (e.type === 2) this.sessions.get(id)!.hasSnapshot = true;
        const line: DomLine = { s: id, t: this.clock.toT(e.timestamp), e };
        this.buffer.push(JSON.stringify(line));
        this.eventCount++;
      }
      return;
    }
    const s = this.sessions.get(id);
    if (!s) return;
    if (msg.k === 'blockers') {
      // checks are repeated while the page lives: anything seen at any time counts (a chart can appear after the first check)
      for (const r of Array.isArray(msg.reasons) ? msg.reasons : []) s.blockers.add(String(r));
      for (const u of Array.isArray(msg.visibleImageUrls) ? msg.visibleImageUrls : []) s.visibleImageUrls.add(String(u));
    }
    else if (msg.k === 'error') s.error = true;
  }

  private flush(): Promise<void> {
    const lines = this.buffer.splice(0);
    this.chain = this.chain.then(async () => {
      if (!lines.length) return;
      try {
        await appendFile(join(this.dir, 'events.jsonl'), lines.join('\n') + '\n');
      } catch {
        this.writeFailed = true; // never let a disk problem here reach the recording itself
      }
    });
    return this.chain;
  }

  private finish(missing: MissingAsset[]): DomSession[] {
    return this.order.map((s) => {
      const blockers = [...s.blockers, ...(s.error ? ['rrweb-error'] : []), ...(s.hasSnapshot ? [] : ['no-snapshot']), ...(this.writeFailed ? ['write-failed'] : [])].sort();
      const mine = missing.filter((m) => m.session === s.id);
      const { replayable, reasons } = sessionReplayable(blockers, [...s.visibleImageUrls], mine);
      return { id: s.id, url: s.url, startMs: s.startMs, endMs: s.endMs, replayable, reasons };
    });
  }

  async stop(): Promise<DomSummary> {
    // the page sends what it still holds and stops recording (the connection outlives the page, and a page that keeps
    // recording would feed its events into the next recording); its messages arrive while `running` is still true
    await this.cdp.send('Runtime.evaluate', { expression: 'window.__aiEditorDomStop && window.__aiEditorDomStop()' }).catch(() => {});
    this.running = false;
    this.off?.();
    this.off = null;
    if (this.timer) clearInterval(this.timer);
    // the browser connection outlives a recording: without this the next one would run the script twice
    if (this.scriptId !== null) await this.cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: this.scriptId }).catch(() => {});
    await this.cdp.send('Runtime.removeBinding', { name: BINDING }).catch(() => {});
    await this.flush();
    const last = this.order[this.order.length - 1];
    if (last) last.endMs = Math.max(last.startMs, this.clock.toT((this.opts.now ?? Date.now)()));
    const { index, missing } = (await this.assets?.close()) ?? { index: {}, missing: [] };
    await writeFile(join(this.dir, 'assets.json'), JSON.stringify(index, null, 2));
    const sessions = this.finish(missing);
    await writeFile(join(this.dir, 'sessions.json'), JSON.stringify({ sessions }, null, 2));
    return { sessions, eventCount: this.eventCount, replayable: sessions.some((s) => s.replayable) };
  }
}
