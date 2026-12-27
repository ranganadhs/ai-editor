import { createHash } from 'node:crypto';
import { access, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AssetIndex } from '../../project/dom';
import type { Cdp } from './domRecorder';

export type AssetType = 'Stylesheet' | 'Font' | 'Image' | 'Other';

export interface MissingAsset {
  url: string;
  type: AssetType;
  reason: string;
  /** The page session that was open when the request was seen (null before any page). */
  session: string | null;
}

const KEPT = new Set(['Image', 'Font', 'Stylesheet']);
const EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/avif': '.avif',
  'image/x-icon': '.ico',
  'font/woff2': '.woff2',
  'font/woff': '.woff',
  'font/ttf': '.ttf',
  'font/otf': '.otf',
  'text/css': '.css',
};
const typeOf = (t: unknown): AssetType => (KEPT.has(String(t)) ? (t as AssetType) : 'Other');

interface Tracked {
  url: string;
  type: AssetType;
  session: string | null;
  status?: number;
  mime?: string;
  /** Addresses this request was redirected from: the page asks for these, the response arrives from `url`. */
  aliases: string[];
}

/**
 * Saves the images, fonts and stylesheets a page loads, so the replay never needs the live site.
 * Files are named by content hash; the index maps each absolute URL to its file.
 */
export class AssetStore {
  private readonly tracked = new Map<string, Tracked>();
  private readonly index: AssetIndex = {};
  private readonly missing = new Map<string, MissingAsset>();
  private chain: Promise<void> = Promise.resolve();
  private total = 0;
  private off: (() => void) | null = null;

  constructor(
    private readonly cdp: Cdp,
    private readonly dir: string,
    private readonly caps: { maxAssetBytes: number; maxTotalBytes: number },
    private readonly currentSession: () => string | null = () => null,
  ) {}

  async attach(): Promise<void> {
    this.off = this.cdp.on((method, p) => {
      if (method === 'Network.requestWillBeSent') {
        const url = String(p.request?.url ?? '');
        const earlier = this.tracked.get(p.requestId);
        if (earlier && p.redirectResponse) {
          // the same request continues at its new address
          earlier.aliases.push(earlier.url);
          earlier.url = url;
        } else if (url && !url.startsWith('data:') && KEPT.has(String(p.type))) {
          this.tracked.set(p.requestId, { url, type: typeOf(p.type), session: this.currentSession(), aliases: [] });
        }
      } else if (method === 'Network.responseReceived') {
        const t = this.tracked.get(p.requestId);
        if (t) {
          t.status = Number(p.response?.status);
          t.mime = String(p.response?.mimeType ?? '');
        }
      } else if (method === 'Network.loadingFinished') {
        const t = this.tracked.get(p.requestId);
        if (t) this.chain = this.chain.then(() => this.save(p.requestId, t));
      } else if (method === 'Network.loadingFailed') {
        const t = this.tracked.get(p.requestId);
        if (t) {
          this.tracked.delete(p.requestId);
          this.lose(t, `failed:${p.errorText ?? 'unknown'}`);
        }
      }
    });
    await this.cdp.send('Network.enable');
  }

  private lose(t: Tracked, reason: string): void {
    if (!this.missing.has(t.url)) this.missing.set(t.url, { url: t.url, type: t.type, reason, session: t.session });
  }

  private async save(requestId: string, t: Tracked): Promise<void> {
    this.tracked.delete(requestId);
    if (this.index[t.url]) return;
    const ok = t.status === undefined || (t.status >= 200 && t.status < 300) || (t.status === 0 && t.url.startsWith('file:'));
    if (!ok) return this.lose(t, `status-${t.status}`);
    let body: Buffer;
    try {
      const r = await this.cdp.send('Network.getResponseBody', { requestId });
      if (typeof r?.body !== 'string') throw new Error('no body');
      body = Buffer.from(r.body, r.base64Encoded ? 'base64' : 'utf8');
    } catch {
      return this.lose(t, 'body-unavailable');
    }
    if (body.length > this.caps.maxAssetBytes) return this.lose(t, 'too-large');
    if (this.total + body.length > this.caps.maxTotalBytes) return this.lose(t, 'total-cap');
    const mime = t.mime || 'application/octet-stream';
    const file = createHash('sha256').update(body).digest('hex') + (EXT[mime] ?? '');
    try {
      await mkdir(this.dir, { recursive: true });
      const path = join(this.dir, file);
      const exists = await access(path).then(() => true, () => false);
      if (!exists) {
        await writeFile(path, body);
        this.total += body.length;
      }
    } catch {
      // a full disk or a missing folder must cost the page its replay, never the recording
      return this.lose(t, 'write-failed');
    }
    this.index[t.url] = { file, mime, status: t.status ?? 200 };
    for (const alias of t.aliases) this.index[alias] = this.index[t.url];
  }

  async close(): Promise<{ index: AssetIndex; missing: MissingAsset[] }> {
    this.off?.();
    this.off = null;
    await this.chain;
    return { index: { ...this.index }, missing: [...this.missing.values()] };
  }
}

/**
 * Decides whether one page session can be replayed: page-side blockers always block; a missing stylesheet or font
 * blocks; a missing image blocks only when it is visible and big enough to be noticed.
 */
export function sessionReplayable(
  blockerReasons: string[],
  visibleImageUrls: string[],
  missing: MissingAsset[],
): { replayable: boolean; reasons: string[] } {
  const blocking = new Set(blockerReasons);
  const notes = new Set<string>();
  for (const m of missing) {
    if (m.type === 'Stylesheet' || m.type === 'Font') blocking.add(`asset-missing:${m.type}`);
    else if (m.type === 'Image' && visibleImageUrls.includes(m.url)) blocking.add('asset-missing:Image');
    else notes.add(`note:${m.url}`);
  }
  return { replayable: blocking.size === 0, reasons: [...blocking, ...notes] };
}
