import { describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CATALOG, ModelManager, type CatalogEntry } from '../../src/app/service/models';

const exists = (p: string) => access(p).then(() => true, () => false);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

const A = randomBytes(3500);
const B = randomBytes(1200);
const catalog: CatalogEntry[] = [
  { id: 'whisper', name: 'Speech model', purpose: 'Turns your voice into text', license: 'MIT', ollama: null, files: [{ dir: 'whisper', name: 'm.bin', url: 'https://x.test/m.bin', bytes: A.length, sha256: sha(A) }] },
  { id: 'kokoro', name: 'Voice', purpose: 'Speaks the narration', license: 'Apache-2.0', ollama: null, files: [{ dir: 'kokoro', name: 'v.onnx', url: 'https://x.test/v.onnx', bytes: B.length, sha256: sha(B) }] },
];

/** A fetch that serves `content`, honours Range, and can drop the connection after some chunks. */
function server(content: Buffer, opts: { ignoreRange?: boolean; dropAfterChunks?: number; serve?: Buffer } = {}) {
  const calls: { url: string; range?: string }[] = [];
  const fetchFn = (async (url: string, init?: { headers?: Record<string, string>; signal?: AbortSignal }) => {
    const range = init?.headers?.Range;
    calls.push({ url, range });
    const m = range && /bytes=(\d+)-/.exec(range);
    const start = m && !opts.ignoreRange ? Number(m[1]) : 0;
    const body = (opts.serve ?? content).subarray(start);
    let sent = 0;
    let chunks = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (opts.dropAfterChunks !== undefined && chunks >= opts.dropAfterChunks) return controller.error(new Error('network drop'));
        if (init?.signal?.aborted) return controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        if (sent >= body.length) return controller.close();
        controller.enqueue(new Uint8Array(body.subarray(sent, sent + 1000)));
        sent += 1000;
        chunks++;
      },
    });
    return new Response(stream, { status: start > 0 ? 206 : 200, headers: { 'content-length': String(body.length) } });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

async function rig(over: { free?: number } = {}) {
  const modelsDir = await mkdtemp(join(tmpdir(), 'dp-models-'));
  const mk = (fetchFn: typeof fetch) => new ModelManager({ modelsDir, catalog, fetchFn, freeBytes: async () => over.free ?? 10 ** 12, ollamaHas: async () => false });
  return { modelsDir, mk };
}
const noop = () => {};

describe('CATALOG', () => {
  it('lists the three models with pinned checksums', () => {
    expect(CATALOG.map((c) => c.id)).toEqual(['whisper', 'kokoro', 'qwen']);
    expect(CATALOG[0].files?.[0].sha256).toBe('c6138d6d58ecc8322097e0f987c32f1be8bb0a18532a3f88f734d1bbf9c41e5d');
    expect(CATALOG[1].files?.map((f) => f.bytes)).toEqual([325505369, 28214398]);
    expect(CATALOG[2].ollama).toBe('qwen2.5:7b-instruct');
  });
});

describe('ModelManager.status', () => {
  it('is missing, then ready once the right bytes are in place', async () => {
    const r = await rig();
    const m = r.mk(server(A).fetchFn);
    expect((await m.status()).find((s) => s.id === 'whisper')).toMatchObject({ state: 'missing', bytesOnDisk: 0 });
    await mkdir(join(r.modelsDir, 'whisper'), { recursive: true });
    await writeFile(join(r.modelsDir, 'whisper', 'm.bin'), A);
    expect((await m.status()).find((s) => s.id === 'whisper')).toMatchObject({ state: 'ready', bytesOnDisk: A.length });
  });

  it('a file with the right size but wrong bytes is not ready (Review Focus 2)', async () => {
    const r = await rig();
    await mkdir(join(r.modelsDir, 'whisper'), { recursive: true });
    await writeFile(join(r.modelsDir, 'whisper', 'm.bin'), randomBytes(A.length));
    expect((await r.mk(server(A).fetchFn).status()).find((s) => s.id === 'whisper')?.state).toBe('missing');
  });
});

describe('ModelManager verification cache', () => {
  const hashing = async () => {
    const r = await rig();
    await mkdir(join(r.modelsDir, 'whisper'), { recursive: true });
    await writeFile(join(r.modelsDir, 'whisper', 'm.bin'), A);
    let calls = 0;
    const mk = () => new ModelManager({ modelsDir: r.modelsDir, catalog, fetchFn: server(A).fetchFn, freeBytes: async () => 10 ** 12, ollamaHas: async () => false, hashFile: async (p) => (calls++, sha(await readFile(p))) });
    return { r, mk, count: () => calls };
  };

  it('hashes a file once, and a later launch trusts that result (the same size and modification time)', async () => {
    const { mk, count } = await hashing();
    expect((await mk().status()).find((s) => s.id === 'whisper')?.state).toBe('ready');
    expect(count()).toBe(1);
    expect((await mk().status()).find((s) => s.id === 'whisper')?.state).toBe('ready'); // a new manager = a new app launch
    expect(count()).toBe(1);
  });

  it('hashes again when the file has been changed', async () => {
    const { r, mk, count } = await hashing();
    await mk().status();
    await new Promise((res) => setTimeout(res, 15));
    await writeFile(join(r.modelsDir, 'whisper', 'm.bin'), randomBytes(A.length)); // same size, new bytes, new mtime
    expect((await mk().status()).find((s) => s.id === 'whisper')?.state).toBe('missing');
    expect(count()).toBe(2);
  });

  it('a file that was just downloaded and verified is not hashed again by the next status()', async () => {
    const r = await rig();
    let calls = 0;
    const m = new ModelManager({ modelsDir: r.modelsDir, catalog, fetchFn: server(A).fetchFn, freeBytes: async () => 10 ** 12, ollamaHas: async () => false, hashFile: async (p) => (calls++, sha(await readFile(p))) });
    await m.download('whisper', noop);
    const afterDownload = calls;
    await m.status();
    expect(calls).toBe(afterDownload);
  });
});

describe('ModelManager.download', () => {
  it('downloads, verifies and reports progress up to the total', async () => {
    const r = await rig();
    const seen: number[][] = [];
    await r.mk(server(A).fetchFn).download('whisper', (d, t) => seen.push([d, t]));
    expect(await readFile(join(r.modelsDir, 'whisper', 'm.bin'))).toEqual(A);
    expect(await exists(join(r.modelsDir, 'whisper', 'm.bin.part'))).toBe(false);
    expect(seen.at(-1)).toEqual([A.length, A.length]);
    expect(seen.every(([d], i) => i === 0 || d >= seen[i - 1][0])).toBe(true);
  });

  it('resumes an interrupted download from its .part file (Review Focus 1)', async () => {
    const r = await rig();
    const first = server(A, { dropAfterChunks: 1 });
    await expect(r.mk(first.fetchFn).download('whisper', noop)).rejects.toThrow('network drop');
    const part = join(r.modelsDir, 'whisper', 'm.bin.part');
    expect((await stat(part)).size).toBe(1000);
    expect((await r.mk(first.fetchFn).status()).find((s) => s.id === 'whisper')).toMatchObject({ state: 'partial', bytesOnDisk: 1000 });
    const second = server(A);
    await r.mk(second.fetchFn).download('whisper', noop);
    expect(second.calls[0].range).toBe('bytes=1000-');
    expect(await readFile(join(r.modelsDir, 'whisper', 'm.bin'))).toEqual(A);
  });

  it('starts over when the server ignores the Range request', async () => {
    const r = await rig();
    await expect(r.mk(server(A, { dropAfterChunks: 1 }).fetchFn).download('whisper', noop)).rejects.toThrow();
    await r.mk(server(A, { ignoreRange: true }).fetchFn).download('whisper', noop);
    expect(await readFile(join(r.modelsDir, 'whisper', 'm.bin'))).toEqual(A);
  });

  it('rejects damaged bytes, removes the partial file and says so (Review Focus 2)', async () => {
    const r = await rig();
    const bad = server(A, { serve: randomBytes(A.length) });
    await expect(r.mk(bad.fetchFn).download('whisper', noop)).rejects.toThrow('checksum mismatch');
    expect(await exists(join(r.modelsDir, 'whisper', 'm.bin'))).toBe(false);
    expect(await exists(join(r.modelsDir, 'whisper', 'm.bin.part'))).toBe(false);
    expect((await r.mk(bad.fetchFn).status()).find((s) => s.id === 'whisper')?.state).toBe('missing');
  });

  it('checks free disk space before asking the server for anything (Review Focus 5)', async () => {
    const r = await rig({ free: 100 });
    const s = server(A);
    await expect(r.mk(s.fetchFn).download('whisper', noop)).rejects.toThrow(/Not enough disk space/);
    expect(s.calls).toEqual([]);
  });

  it('HTTP 416 (the partial file no longer fits the server copy) removes the partial file so a retry starts clean', async () => {
    const r = await rig();
    const dir = join(r.modelsDir, 'whisper');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'm.bin.part'), A.subarray(0, 500));
    const stale = (async () => new Response('', { status: 416 })) as unknown as typeof fetch;
    await expect(r.mk(stale).download('whisper', noop)).rejects.toThrow(/416/);
    expect(await exists(join(dir, 'm.bin.part'))).toBe(false);
    await r.mk(server(A).fetchFn).download('whisper', noop);
    expect(await readFile(join(dir, 'm.bin'))).toEqual(A);
  });

  it('pausing (abort) keeps the partial file and rejects with "paused"', async () => {
    const r = await rig();
    const ac = new AbortController();
    const p = r.mk(server(A).fetchFn).download('whisper', (d) => d >= 1000 && ac.abort(), ac.signal);
    await expect(p).rejects.toThrow('paused');
    expect((await r.mk(server(A).fetchFn).status()).find((s) => s.id === 'whisper')?.state).toBe('partial');
    await r.mk(server(A).fetchFn).download('whisper', noop);
    expect(await readFile(join(r.modelsDir, 'whisper', 'm.bin'))).toEqual(A);
  });

  it('an already complete model downloads nothing', async () => {
    const r = await rig();
    await mkdir(join(r.modelsDir, 'whisper'), { recursive: true });
    await writeFile(join(r.modelsDir, 'whisper', 'm.bin'), A);
    const s = server(A);
    await r.mk(s.fetchFn).download('whisper', noop);
    expect(s.calls).toEqual([]);
  });
});

describe('Ollama-managed model (qwen)', () => {
  const full: CatalogEntry[] = [...catalog, { id: 'qwen', name: 'Script writer', purpose: 'Writes the narration', license: 'Apache-2.0', files: null, ollama: 'qwen2.5:7b-instruct', approxBytes: 4_700_000_000 }];
  const ndjson = (lines: object[]) => lines.map((l) => JSON.stringify(l)).join('\n') + '\n';
  const mk = async (over: { has?: boolean; busy?: boolean; body?: string; run?: (c: string, a: string[]) => Promise<{ code: number; stdout: string; stderr: string }> } = {}) => {
    const modelsDir = await mkdtemp(join(tmpdir(), 'dp-models-q-'));
    const calls: { url: string; body?: string }[] = [];
    const fetchFn = (async (url: string, init?: { body?: string }) => {
      calls.push({ url, body: init?.body });
      return new Response(over.body ?? '', { status: 200 });
    }) as unknown as typeof fetch;
    const ran: string[] = [];
    const m = new ModelManager({
      modelsDir, catalog: full, fetchFn,
      freeBytes: async () => 10 ** 12,
      ollamaHas: async () => over.has ?? false,
      isBusy: () => over.busy ?? false,
      withServer: async (run) => run(),
      run: (async (c: string, a: string[]) => (ran.push(`${c} ${a.join(' ')}`), over.run ? over.run(c, a) : { code: 0, stdout: '', stderr: '' })) as never,
    });
    return { m, calls, ran, modelsDir };
  };

  it('is ready when Ollama has it and missing when not', async () => {
    expect((await (await mk({ has: true })).m.status()).find((s) => s.id === 'qwen')).toMatchObject({ state: 'ready', sizeBytes: 4_700_000_000 });
    expect((await (await mk()).m.status()).find((s) => s.id === 'qwen')?.state).toBe('missing');
  });

  it('pulls through the Ollama server and sums progress over its layers', async () => {
    const body = ndjson([
      { status: 'pulling manifest' },
      { status: 'pulling aaa', digest: 'aaa', total: 1000, completed: 250 },
      { status: 'pulling bbb', digest: 'bbb', total: 3000, completed: 0 },
      { status: 'pulling aaa', digest: 'aaa', total: 1000, completed: 1000 },
      { status: 'pulling bbb', digest: 'bbb', total: 3000, completed: 3000 },
      { status: 'success' },
    ]);
    const r = await mk({ body });
    const seen: number[][] = [];
    await r.m.download('qwen', (d, t) => seen.push([d, t]));
    expect(r.calls[0].url).toMatch(/\/api\/pull$/);
    expect(JSON.parse(r.calls[0].body!)).toEqual({ model: 'qwen2.5:7b-instruct', stream: true });
    expect(seen.at(-1)).toEqual([4000, 4000]);
  });

  it('turns an error line from Ollama into an error', async () => {
    const r = await mk({ body: ndjson([{ status: 'pulling manifest' }, { error: 'pull model manifest: file does not exist' }]) });
    await expect(r.m.download('qwen', noop)).rejects.toThrow('file does not exist');
  });

  it('removing it runs `ollama rm`; removing a downloaded model deletes its files and partial files', async () => {
    const r = await mk();
    await r.m.remove('qwen');
    expect(r.ran).toEqual(['ollama rm qwen2.5:7b-instruct']);
    await mkdir(join(r.modelsDir, 'whisper'), { recursive: true });
    await writeFile(join(r.modelsDir, 'whisper', 'm.bin'), A);
    await writeFile(join(r.modelsDir, 'whisper', 'm.bin.part'), 'x');
    await r.m.remove('whisper');
    expect(await exists(join(r.modelsDir, 'whisper', 'm.bin'))).toBe(false);
    expect(await exists(join(r.modelsDir, 'whisper', 'm.bin.part'))).toBe(false);
  });

  it('removing the Ollama model happens with a server available (the app starts one if needed)', async () => {
    const order: string[] = [];
    const modelsDir = await mkdtemp(join(tmpdir(), 'dp-models-q2-'));
    const m = new ModelManager({
      modelsDir, catalog: full, fetchFn: server(A).fetchFn, freeBytes: async () => 10 ** 12, ollamaHas: async () => true,
      withServer: async (run) => (order.push('server up'), run()),
      run: (async () => (order.push('ollama rm'), { code: 0, stdout: '', stderr: '' })) as never,
    });
    await m.remove('qwen');
    expect(order).toEqual(['server up', 'ollama rm']);
  });

  it('checks free disk space before pulling the big model (Review Focus 5)', async () => {
    const modelsDir = await mkdtemp(join(tmpdir(), 'dp-models-q3-'));
    const calls: string[] = [];
    const m = new ModelManager({
      modelsDir, catalog: full, freeBytes: async () => 100, ollamaHas: async () => false,
      fetchFn: (async (u: string) => (calls.push(u), new Response(''))) as unknown as typeof fetch,
      withServer: async (run) => run(),
    });
    await expect(m.download('qwen', noop)).rejects.toThrow(/Not enough disk space/);
    expect(calls).toEqual([]);
  });

  it('a failing `ollama rm` is reported', async () => {
    const r = await mk({ run: async () => ({ code: 1, stdout: '', stderr: 'model not found' }) });
    await expect(r.m.remove('qwen')).rejects.toThrow(/model not found/);
  });

  it('refuses to delete any model while a job is running (Review Focus 4)', async () => {
    const r = await mk({ busy: true });
    for (const id of ['whisper', 'kokoro', 'qwen'] as const) await expect(r.m.remove(id)).rejects.toThrow('That model is in use by a running job.');
    expect(r.ran).toEqual([]);
  });
});

describe.skipIf(!process.env.RUN_NETWORK)('real network download', () => {
  it('downloads the real voices file, verifies its checksum, and resumes after a cut-off', async () => {
    const voices = CATALOG.find((c) => c.id === 'kokoro')!.files!.find((f) => f.name === 'voices-v1.0.bin')!;
    const only: CatalogEntry[] = [{ id: 'kokoro', name: 'Voice', purpose: '', license: '', ollama: null, files: [voices] }];
    const modelsDir = await mkdtemp(join(tmpdir(), 'dp-models-net-'));
    const m = new ModelManager({ modelsDir, catalog: only });
    const ac = new AbortController();
    await expect(m.download('kokoro', (d) => d > 5_000_000 && ac.abort(), ac.signal)).rejects.toThrow('paused');
    expect((await m.status())[0].state).toBe('partial');
    await m.download('kokoro', noop);
    expect((await m.status())[0]).toMatchObject({ state: 'ready', bytesOnDisk: voices.bytes });
  }, 300_000);
});
