import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, open, readFile, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULTS } from '../../config';
import { runCommand } from '../../lib/exec';
import { withOllama } from './ollama';

export type ModelId = 'whisper' | 'kokoro' | 'qwen';

export interface FileSpec {
  /** Folder under the models directory. */
  dir: string;
  name: string;
  url: string;
  bytes: number;
  sha256: string;
}
export interface CatalogEntry {
  id: ModelId;
  name: string;
  purpose: string;
  license: string;
  /** Downloaded files (null for a model that Ollama manages). */
  files: FileSpec[] | null;
  /** The Ollama model name, for a model Ollama pulls and stores itself. */
  ollama: string | null;
  /** Size shown for an Ollama model (its real size is only known to the server). */
  approxBytes?: number;
}
export interface ModelInfo {
  id: ModelId;
  name: string;
  purpose: string;
  license: string;
  sizeBytes: number;
  state: 'missing' | 'partial' | 'ready';
  bytesOnDisk: number;
}

const KOKORO = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1';
export const CATALOG: CatalogEntry[] = [
  {
    id: 'whisper',
    name: 'Speech model',
    purpose: 'Whisper small.en · turns what you say into text',
    license: 'MIT',
    ollama: null,
    files: [{ dir: 'whisper', name: 'ggml-small.en.bin', url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin', bytes: 487614201, sha256: 'c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d' }],
  },
  {
    id: 'kokoro',
    name: 'Narration voice',
    purpose: 'Kokoro · speaks the script in a natural voice',
    license: 'Apache-2.0',
    ollama: null,
    files: [
      { dir: 'kokoro', name: 'kokoro-v1.0.onnx', url: `${KOKORO}/kokoro-v1.0.onnx`, bytes: 325505369, sha256: 'beb0d1848dee9a49da392cc3df26958d46cfa35d321edf434f52949153f0df3a' },
      { dir: 'kokoro', name: 'voices-v1.0.bin', url: `${KOKORO}/voices-v1.0.bin`, bytes: 28214398, sha256: 'bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d' },
    ],
  },
  {
    id: 'qwen',
    name: 'Script writer',
    purpose: 'Qwen2.5 7B · cleans up grammar and writes the narration',
    license: 'Apache-2.0',
    files: null,
    ollama: DEFAULTS.ollamaModel,
    approxBytes: 4_700_000_000,
  },
];

const SAFETY_MARGIN = 200 * 1024 * 1024;
const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError' || (e as Error)?.message === 'paused';

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

export interface ModelManagerDeps {
  modelsDir: string;
  catalog?: CatalogEntry[];
  fetchFn?: typeof fetch;
  /** Free bytes on the disk that holds the models. */
  freeBytes?: () => Promise<number>;
  /** Whether Ollama already has this model (looks at Ollama's own folder by default). */
  ollamaHas?: (name: string) => Promise<boolean>;
  /** SHA-256 of a file (injectable so tests can count how often files are read). */
  hashFile?: (path: string) => Promise<string>;
  /** True while a job runs: models in use cannot be deleted. */
  isBusy?: () => boolean;
  /** Runs `fn` with an Ollama server available (starting and stopping one if needed). Defaults to `withOllama`. */
  withServer?: <T>(run: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
  run?: typeof runCommand;
  ollamaHost?: string;
}

/** Knows the three models, what is on disk, and how to fetch each one. Files are checksum-verified before they count. */
export class ModelManager {
  protected readonly catalog: CatalogEntry[];
  protected readonly fetchFn: typeof fetch;
  private readonly verifiedCache = new Set<string>();
  /** What an earlier run already checked: `<dir>/<name>` -> size and modification time at that moment. */
  private known: Record<string, { size: number; mtimeMs: number }> | null = null;

  constructor(protected readonly deps: ModelManagerDeps) {
    this.catalog = deps.catalog ?? CATALOG;
    this.fetchFn = deps.fetchFn ?? fetch;
  }

  protected entry(id: ModelId): CatalogEntry {
    const e = this.catalog.find((c) => c.id === id);
    if (!e) throw new Error(`Unknown model: ${id}`);
    return e;
  }

  private path(f: FileSpec) {
    return join(this.deps.modelsDir, f.dir, f.name);
  }

  private get knownFile() {
    return join(this.deps.modelsDir, '.verified.json');
  }

  private async loadKnown() {
    if (!this.known) this.known = JSON.parse(await readFile(this.knownFile, 'utf8').catch(() => '{}'));
    return this.known!;
  }

  private async remember(f: FileSpec, st: { size: number; mtimeMs: number }) {
    const known = await this.loadKnown();
    known[`${f.dir}/${f.name}`] = { size: st.size, mtimeMs: st.mtimeMs };
    await mkdir(this.deps.modelsDir, { recursive: true });
    await writeFile(this.knownFile, JSON.stringify(known)).catch(() => {}); // best effort: only saves time next launch
  }

  /** True when the file has the right size and checksum. A result is remembered across launches while size and mtime stay the same. */
  private async verified(f: FileSpec): Promise<boolean> {
    const path = this.path(f);
    const st = await stat(path).catch(() => null);
    if (!st || st.size !== f.bytes) return false;
    const key = `${path}:${st.size}:${st.mtimeMs}`;
    if (this.verifiedCache.has(key)) return true;
    const before = (await this.loadKnown())[`${f.dir}/${f.name}`];
    if (before && before.size === st.size && before.mtimeMs === st.mtimeMs) {
      this.verifiedCache.add(key);
      return true;
    }
    if ((await (this.deps.hashFile ?? sha256File)(path)) !== f.sha256) return false;
    this.verifiedCache.add(key);
    await this.remember(f, st);
    return true;
  }

  private async ollamaHas(name: string): Promise<boolean> {
    if (this.deps.ollamaHas) return this.deps.ollamaHas(name);
    const [model, tag = 'latest'] = name.split(':');
    return existsSync(join(homedir(), '.ollama', 'models', 'manifests', 'registry.ollama.ai', 'library', model, tag));
  }

  async status(): Promise<ModelInfo[]> {
    const out: ModelInfo[] = [];
    for (const e of this.catalog) {
      const base = { id: e.id, name: e.name, purpose: e.purpose, license: e.license };
      if (e.ollama) {
        const ready = await this.ollamaHas(e.ollama);
        out.push({ ...base, sizeBytes: e.approxBytes ?? 0, state: ready ? 'ready' : 'missing', bytesOnDisk: ready ? (e.approxBytes ?? 0) : 0 });
        continue;
      }
      let onDisk = 0;
      let ready = 0;
      let anyPart = false;
      for (const f of e.files ?? []) {
        if (await this.verified(f)) {
          ready++;
          onDisk += f.bytes;
        } else {
          const part = await stat(`${this.path(f)}.part`).catch(() => null);
          if (part) {
            anyPart = true;
            onDisk += part.size;
          }
        }
      }
      const total = (e.files ?? []).reduce((n, f) => n + f.bytes, 0);
      const files = e.files ?? [];
      out.push({ ...base, sizeBytes: total, state: ready === files.length ? 'ready' : anyPart || ready > 0 ? 'partial' : 'missing', bytesOnDisk: onDisk });
    }
    return out;
  }

  /**
   * Fetches what is missing. Safe to call again after an interruption: a `.part` file is continued, and a finished
   * file only counts once its checksum matches. Pausing (abort) keeps the partial file and rejects with "paused".
   */
  async download(id: ModelId, onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<void> {
    const e = this.entry(id);
    if (e.ollama) return this.pullOllama(e, onProgress, signal);
    const files = e.files ?? [];
    const total = files.reduce((n, f) => n + f.bytes, 0);
    const pending: FileSpec[] = [];
    let done = 0;
    for (const f of files) {
      if (await this.verified(f)) done += f.bytes;
      else pending.push(f);
    }
    if (pending.length === 0) return onProgress(total, total);

    let have = 0;
    for (const f of pending) have += (await stat(`${this.path(f)}.part`).catch(() => null))?.size ?? 0;
    const need = total - done - have + SAFETY_MARGIN;
    const free = await (this.deps.freeBytes ?? (() => this.freeOnDisk()))();
    if (free < need) {
      const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
      throw new Error(`Not enough disk space: need ${gb(need)} GB free, have ${gb(free)} GB.`);
    }
    for (const f of pending) {
      await this.fetchFile(f, signal, (n) => onProgress(done + n, total));
      done += f.bytes;
      onProgress(done, total);
    }
  }

  private async freeOnDisk(dir: string = this.deps.modelsDir): Promise<number> {
    await mkdir(dir, { recursive: true });
    const s = await statfs(dir);
    return s.bavail * s.bsize;
  }

  private async fetchFile(f: FileSpec, signal: AbortSignal | undefined, onFile: (bytes: number) => void): Promise<void> {
    const final = this.path(f);
    const part = `${final}.part`;
    await mkdir(dirname(final), { recursive: true });
    let start = (await stat(part).catch(() => null))?.size ?? 0;
    if (start > f.bytes) {
      await rm(part, { force: true });
      start = 0;
    }
    if (start < f.bytes) {
      let res: Response;
      try {
        res = await this.fetchFn(f.url, { headers: start > 0 ? { Range: `bytes=${start}-` } : {}, signal, redirect: 'follow' });
      } catch (e) {
        throw isAbort(e) ? new Error('paused') : e;
      }
      if (res.status === 416) await rm(part, { force: true }); // the partial file no longer fits the server's copy: retry clean
      if (!res.ok) throw new Error(`The download failed (HTTP ${res.status}) from ${new URL(f.url).host}.`);
      if (res.status === 200) start = 0; // the server ignored the Range request: start the file again
      const handle = await open(part, start > 0 ? 'a' : 'w');
      let offset = start;
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          if (signal?.aborted) throw new Error('paused');
          await handle.write(chunk);
          offset += chunk.length;
          onFile(offset);
        }
        if (signal?.aborted) throw new Error('paused');
      } catch (e) {
        throw isAbort(e) ? new Error('paused') : e;
      } finally {
        await handle.close();
      }
    }
    const size = (await stat(part)).size;
    if (size !== f.bytes || (await (this.deps.hashFile ?? sha256File)(part)) !== f.sha256) {
      await rm(part, { force: true });
      throw new Error('The download was damaged (checksum mismatch). Try again.');
    }
    const { rename } = await import('node:fs/promises');
    await rename(part, final);
    await this.remember(f, await stat(final)); // just verified: the next status() need not read it again
  }

  protected async pullOllama(e: CatalogEntry, onProgress: (done: number, total: number) => void, signal?: AbortSignal): Promise<void> {
    const model = e.ollama!;
    // the pull stores into Ollama's own folder, not ours: check the disk that holds it
    const need = (e.approxBytes ?? 0) + SAFETY_MARGIN;
    const free = await (this.deps.freeBytes ?? (() => this.freeOnDisk(join(homedir(), '.ollama'))))();
    if (free < need) {
      const gb = (n: number) => (n / 1024 ** 3).toFixed(1);
      throw new Error(`Not enough disk space: need ${gb(need)} GB free, have ${gb(free)} GB.`);
    }
    const host = this.deps.ollamaHost ?? DEFAULTS.ollamaHost;
    const withServer = this.deps.withServer ?? ((run, sig) => withOllama(run, { signal: sig, requireModel: false }));
    await withServer(async () => {
      let res: Response;
      try {
        res = await this.fetchFn(`${host}/api/pull`, { method: 'POST', body: JSON.stringify({ model, stream: true }), headers: { 'content-type': 'application/json' }, signal });
      } catch (err) {
        throw isAbort(err) ? new Error('paused') : err;
      }
      if (!res.ok) throw new Error(`Ollama could not start the download (HTTP ${res.status}).`);
      const layers = new Map<string, { total: number; completed: number }>();
      let pending = '';
      const handle = (line: string) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line) as { error?: string; digest?: string; total?: number; completed?: number };
        if (msg.error) throw new Error(msg.error);
        if (msg.digest && msg.total) {
          layers.set(msg.digest, { total: msg.total, completed: msg.completed ?? 0 });
          let done = 0;
          let total = 0;
          for (const l of layers.values()) {
            done += l.completed;
            total += l.total;
          }
          onProgress(done, total);
        }
      };
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          if (signal?.aborted) throw new Error('paused');
          pending += new TextDecoder().decode(chunk, { stream: true });
          const lines = pending.split('\n');
          pending = lines.pop() ?? '';
          lines.forEach(handle);
        }
        handle(pending);
      } catch (err) {
        throw isAbort(err) ? new Error('paused') : err;
      }
    }, signal);
  }

  /** Deletes a model's files (and any partial download); an Ollama model is removed with `ollama rm`. */
  async remove(id: ModelId): Promise<void> {
    if (this.deps.isBusy?.()) throw new Error('That model is in use by a running job.');
    const e = this.entry(id);
    if (e.ollama) {
      // `ollama rm` talks to the server, which the app only runs around jobs: start one for this
      const withServer = this.deps.withServer ?? ((run) => withOllama(run, { requireModel: false }));
      const r = await withServer(() => (this.deps.run ?? runCommand)('ollama', ['rm', e.ollama!]));
      if (r.code !== 0) throw new Error(`Could not remove the model: ${r.stderr.trim() || `ollama exited with ${r.code}`}`);
      return;
    }
    for (const f of e.files ?? []) {
      await rm(this.path(f), { force: true });
      await rm(`${this.path(f)}.part`, { force: true });
    }
  }
}
