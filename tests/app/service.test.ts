import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JobEvent } from '../../src/app/api';
import { createService } from '../../src/app/service';
import { STAGES, type StageFns } from '../../src/pipeline';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta, Script, Transcript } from '../../src/project/types';

const BUSY = 'This project is busy. Wait for it to finish or cancel it.';
const meta: ProjectMeta = { version: 1, viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 9000, glossary: [], stages: {} };
const words = (...t: [string, number][]): Transcript => ({
  words: t.map(([text, confidence], i) => ({ text, start: i * 400, end: i * 400 + 300, confidence })),
});
const script = (status: Script['status'] = 'draft', flags: string[] = []): Script => ({
  status,
  beats: [{ id: 0, text: 'Add a customer.', srcStart: 0, srcEnd: 1000, source: 'llm', flags }],
});

async function rig(over: Partial<Record<(typeof STAGES)[number], (root: string) => Promise<void>>> = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'dp-svc-'));
  const events: JobEvent[] = [];
  const fns = Object.fromEntries(STAGES.map((n) => [n, async (root: string) => void (await over[n]?.(root))])) as unknown as StageFns;
  const svc = createService({ projectsDir: dir, fns, emit: (e) => events.push(e) });
  const make = async (id: string, files: { transcript?: Transcript; script?: Script } = {}) => {
    const root = join(dir, id);
    const p = projectPaths(root);
    await writeJson(p.meta, { ...meta, name: id });
    if (files.transcript) await writeJson(p.transcript, files.transcript);
    if (files.script) await writeJson(p.script, files.script);
    return { root, p };
  };
  return { dir, svc, events, make };
}

describe('service: projects', () => {
  it('lists nothing for a missing folder', async () => {
    const svc = createService({ projectsDir: join(tmpdir(), 'dp-nope-' + Date.now()), fns: {} as StageFns, emit: () => {} });
    expect(await svc.projects.list()).toEqual([]);
  });

  it('shows a half-written project.json as incomplete instead of breaking the list (Review Focus 1)', async () => {
    const r = await rig();
    await r.make('good', { transcript: words(['hello', 0.9]) });
    await mkdir(join(r.dir, 'broken'));
    await writeFile(join(r.dir, 'broken', 'project.json'), '{not json');
    const list = await r.svc.projects.list();
    expect(list.find((c) => c.id === 'broken')?.status).toBe('incomplete');
    expect(list.find((c) => c.id === 'good')?.status).toBe('transcript-review');
  });

  it('counts unsure words and flagged beats, and marks the project that has a job', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const r = await rig({ transcribe: async () => void (await gate) });
    const a = await r.make('a', { transcript: words(['costumer', 0.3], ['add', 0.9]) });
    await r.make('b', { transcript: words(['hi', 0.9]), script: script('draft', ['unsupported: Pro']) });
    const first = await r.svc.projects.list();
    expect(first.find((c) => c.id === 'a')).toMatchObject({ status: 'transcript-review', flagged: 1, job: null });
    expect(first.find((c) => c.id === 'b')).toMatchObject({ status: 'script-review', flagged: 1 });
    await r.svc.jobs.process(a.root);
    await new Promise((res) => setTimeout(res, 20));
    expect((await r.svc.projects.list()).find((c) => c.id === 'a')?.job).toMatchObject({ kind: 'process', stage: 'transcribe' });
    release();
    await r.svc.whenIdle();
  });
});

describe('service: editing while busy and idempotence', () => {
  it('refuses every edit while a job runs on that project (Review Focus 2)', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const r = await rig({ transcribe: async () => void (await gate) });
    const a = await r.make('a', { transcript: words(['costumer', 0.3]), script: script() });
    await r.svc.jobs.process(a.root);
    await new Promise((res) => setTimeout(res, 20));
    await expect(r.svc.transcript.fixWord(a.root, 0, 'customer', false)).rejects.toThrow(BUSY);
    await expect(r.svc.transcript.setLineText(a.root, 0, 'x')).rejects.toThrow(BUSY);
    await expect(r.svc.transcript.addTerm(a.root, { term: 'Acme' })).rejects.toThrow(BUSY);
    await expect(r.svc.transcript.removeTerm(a.root, 'Acme')).rejects.toThrow(BUSY);
    await expect(r.svc.script.editBeat(a.root, 0, 'x')).rejects.toThrow(BUSY);
    await expect(r.svc.script.restore(a.root, 0)).rejects.toThrow(BUSY);
    await expect(r.svc.script.approve(a.root)).rejects.toThrow(BUSY);
    await expect(r.svc.jobs.process(a.root)).rejects.toThrow('another job is running');
    release();
    await r.svc.whenIdle();
  });

  it('fixing the same word twice changes nothing the second time', async () => {
    const r = await rig();
    const a = await r.make('a', { transcript: words(['costumer', 0.3], ['name', 0.9]) });
    const one = await r.svc.transcript.fixWord(a.root, 0, 'customer', false);
    expect(one.lines[0].words[0].text).toBe('customer');
    const t1 = (await stat(a.p.transcript)).mtimeMs;
    await new Promise((res) => setTimeout(res, 15));
    const two = await r.svc.transcript.fixWord(a.root, 0, 'customer', false);
    expect(two.lines[0].words[0].text).toBe('customer');
    expect((await stat(a.p.transcript)).mtimeMs).toBe(t1);
  });
});

describe('service: jobs', () => {
  it('makeClip needs an approved script', async () => {
    const r = await rig();
    const a = await r.make('a', { transcript: words(['hi', 0.9]), script: script('draft') });
    await expect(r.svc.jobs.makeClip(a.root)).rejects.toThrow('Approve the script first.');
  });

  it('makeClip runs from voice; rewriteAgain drops the old script before the rewrite runs; rerender runs from zoom', async () => {
    const ran: string[] = [];
    let scriptWasThere: boolean | null = null;
    const r = await rig({
      voice: async () => void ran.push('voice'),
      zoom: async () => void ran.push('zoom'),
      rewrite: async (root) => {
        scriptWasThere = await access(projectPaths(root).script).then(() => true, () => false);
        ran.push('rewrite');
      },
    });
    const a = await r.make('a', { transcript: words(['hi', 0.9]), script: script('approved') });
    await r.svc.jobs.makeClip(a.root);
    await r.svc.whenIdle();
    expect(ran[0]).toBe('voice');
    ran.length = 0;
    await r.svc.jobs.rerender(a.root);
    await r.svc.whenIdle();
    expect(ran[0]).toBe('zoom');
    ran.length = 0;
    await r.svc.jobs.rewriteAgain(a.root);
    await r.svc.whenIdle();
    expect(ran[0]).toBe('rewrite');
    expect(scriptWasThere).toBe(false);
  });

  it('audioUrl points at the original microphone track', async () => {
    const r = await rig();
    const a = await r.make('a');
    expect(await r.svc.transcript.audioUrl(a.root)).toMatch(/^file:\/\/.*raw\/mic\.wav$/);
  });
});

describe('service: robustness found in the final review', () => {
  it('Write it again in one project does not delete its script when another project is busy', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const r = await rig({ transcribe: async () => void (await gate) });
    const a = await r.make('a', { transcript: words(['x', 0.9]) });
    const b = await r.make('b', { transcript: words(['hi', 0.9]), script: script('draft') });
    await r.svc.jobs.process(a.root);
    await new Promise((res) => setTimeout(res, 20));
    await expect(r.svc.jobs.rewriteAgain(b.root)).rejects.toThrow('another job is running');
    expect(await access(b.p.script).then(() => true, () => false)).toBe(true);
    release();
    await r.svc.whenIdle();
  });

  it('jobs.last remembers how the last job for a project ended, so a fast failure is not lost', async () => {
    const r = await rig({ transcribe: async () => { throw new Error('model missing'); } });
    const a = await r.make('a', { transcript: words(['x', 0.9]) });
    await r.svc.jobs.process(a.root);
    await r.svc.whenIdle();
    expect(await r.svc.jobs.last(a.root)).toMatchObject({ type: 'error', message: 'model missing' });
    expect(await r.svc.jobs.last('/elsewhere')).toBeNull();
  });

  it('a failure before any stage runs still produces an error event', async () => {
    const r = await rig();
    const root = join(r.dir, 'ghost'); // no project.json at all
    await r.svc.jobs.process(root);
    await r.svc.whenIdle();
    expect(r.events.some((e) => e.type === 'error' && e.root === root)).toBe(true);
  });

  it('shutdown cancels the running job and waits for it to finish', async () => {
    let sawAbort = false;
    const r = await rig({ transcribe: async () => {} });
    const fns = { ...({} as object) };
    void fns;
    const svc = createService({
      projectsDir: r.dir,
      emit: () => {},
      fns: Object.fromEntries(STAGES.map((n) => [n, async (_root: string, ctx: { signal: AbortSignal }) => {
        if (n === 'transcribe') await new Promise<void>((res) => ctx.signal.addEventListener('abort', () => ((sawAbort = true), res())));
      }])) as unknown as StageFns,
    });
    const a = await r.make('a', { transcript: words(['x', 0.9]) });
    await svc.jobs.process(a.root);
    await new Promise((res) => setTimeout(res, 20));
    expect(svc.busy).toBe(true);
    await svc.shutdown();
    expect(sawAbort).toBe(true);
    expect(svc.busy).toBe(false);
  });
});

describe('service: models and system', () => {
  const fakeManager = (impl: { download?: (id: string, p: (d: number, t: number) => void, s?: AbortSignal) => Promise<void> } = {}) => {
    const removed: string[] = [];
    return {
      removed,
      status: async () => [{ id: 'whisper', name: 'Speech model', purpose: 'p', license: 'MIT', sizeBytes: 10, state: 'ready' as const, bytesOnDisk: 10 }],
      download: impl.download ?? (async (_id: string, p: (d: number, t: number) => void) => p(10, 10)),
      remove: async (id: string) => void removed.push(id),
    };
  };
  const mk = async (manager: ReturnType<typeof fakeManager>, extra: { fns?: StageFns } = {}) => {
    const events: unknown[] = [];
    const svc = createService({
      projectsDir: await mkdtemp(join(tmpdir(), 'dp-svc-m-')),
      fns: extra.fns ?? ({} as StageFns),
      emit: () => {},
      emitModel: (e) => events.push(e),
      models: manager as never,
      system: async () => [{ id: 'ffmpeg', name: 'FFmpeg', ok: false, fix: 'brew install ffmpeg' }],
    });
    return { svc, events };
  };

  it('reports status and the system check', async () => {
    const { svc } = await mk(fakeManager());
    expect((await svc.models.status())[0].id).toBe('whisper');
    expect((await svc.system.check())[0]).toMatchObject({ id: 'ffmpeg', fix: 'brew install ffmpeg' });
  });

  it('download returns at once; progress events carry the id, then a done event', async () => {
    const { svc, events } = await mk(fakeManager({ download: async (_id, p) => { p(5, 10); p(10, 10); } }));
    await svc.models.download('whisper');
    await svc.whenIdle();
    expect(events).toEqual([
      { type: 'model-progress', id: 'whisper', done: 5, total: 10 },
      { type: 'model-progress', id: 'whisper', done: 10, total: 10 },
      { type: 'model-done', id: 'whisper' },
    ]);
  });

  it('only one download at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { svc } = await mk(fakeManager({ download: async () => void (await gate) }));
    await svc.models.download('whisper');
    await expect(svc.models.download('kokoro')).rejects.toThrow('A download is already running.');
    release();
    await svc.whenIdle();
  });

  it('pause aborts the download and says paused', async () => {
    const { svc, events } = await mk(
      fakeManager({ download: (_id, _p, signal) => new Promise((_res, rej) => signal?.addEventListener('abort', () => rej(new Error('paused')))) }),
    );
    await svc.models.download('whisper');
    await svc.models.pause('whisper');
    await svc.whenIdle();
    expect(events).toEqual([{ type: 'model-paused', id: 'whisper' }]);
  });

  it('a failed download emits the reason', async () => {
    const { svc, events } = await mk(fakeManager({ download: async () => { throw new Error('Not enough disk space: need 5.0 GB free, have 1.0 GB.'); } }));
    await svc.models.download('whisper');
    await svc.whenIdle();
    expect(events).toEqual([{ type: 'model-error', id: 'whisper', message: 'Not enough disk space: need 5.0 GB free, have 1.0 GB.' }]);
  });

  it('a download alone counts as busy, so closing the window shuts it down (and shutdown pauses it)', async () => {
    let paused = false;
    const { svc, events } = await mk(
      fakeManager({ download: (_id, _p, signal) => new Promise((_res, rej) => signal?.addEventListener('abort', () => ((paused = true), rej(new Error('paused'))))) }),
    );
    expect(svc.busy).toBe(false);
    await svc.models.download('whisper');
    expect(svc.busy).toBe(true);
    await svc.shutdown();
    expect(paused).toBe(true);
    expect(svc.busy).toBe(false);
    expect(events).toEqual([{ type: 'model-paused', id: 'whisper' }]);
  });

  it('a pause that surfaces as any error is still a pause (decided by the abort, not the message)', async () => {
    const { svc, events } = await mk(
      fakeManager({ download: (_id, _p, signal) => new Promise((_res, rej) => signal?.addEventListener('abort', () => rej(new Error('cancelled')))) }),
    );
    await svc.models.download('whisper');
    await svc.models.pause('whisper');
    await svc.whenIdle();
    expect(events).toEqual([{ type: 'model-paused', id: 'whisper' }]);
  });

  it('refuses to delete a model while a job runs or while it is downloading', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const manager = fakeManager({ download: async () => void (await gate) });
    const fns = Object.fromEntries(STAGES.map((n) => [n, async () => { if (n === 'transcribe') await gate; }])) as unknown as StageFns;
    const { svc } = await mk(manager, { fns });
    await svc.models.download('kokoro');
    await expect(svc.models.remove('kokoro')).rejects.toThrow('That model is downloading right now.');
    release();
    await svc.whenIdle();
    await svc.models.remove('kokoro');
    expect(manager.removed).toEqual(['kokoro']);
  });
});

describe('service: pre-flight (Review Focus 3)', () => {
  const MSG = 'Missing: Whisper (speech to text) — brew install whisper-cpp';
  it('refuses to start a job whose requirements are missing, before touching anything', async () => {
    const kinds: string[] = [];
    const r = await rig();
    const a = await r.make('a', { transcript: words(['x', 0.9]), script: script('approved') });
    const svc = createService({
      projectsDir: r.dir,
      emit: (e) => r.events.push(e),
      fns: Object.fromEntries(STAGES.map((n) => [n, async () => void kinds.push(n)])) as unknown as StageFns,
      preflight: async (kind) => (kinds.push(`check:${kind}`), MSG),
    });
    await expect(svc.jobs.process(a.root)).rejects.toThrow(MSG);
    await expect(svc.jobs.rewriteAgain(a.root)).rejects.toThrow(MSG);
    await expect(svc.jobs.makeClip(a.root)).rejects.toThrow(MSG);
    await expect(svc.jobs.rerender(a.root)).rejects.toThrow(MSG);
    expect(kinds).toEqual(['check:process', 'check:rewrite', 'check:make', 'check:rerender']);
    expect(await access(a.p.script).then(() => true, () => false)).toBe(true); // rewriteAgain deleted nothing
    expect(r.events).toEqual([]);
  });

  it('starts normally when nothing is missing', async () => {
    const r = await rig();
    const a = await r.make('a', { transcript: words(['x', 0.9]) });
    const svc = createService({ projectsDir: r.dir, emit: () => {}, fns: Object.fromEntries(STAGES.map((n) => [n, async () => {}])) as unknown as StageFns, preflight: async () => null });
    await svc.jobs.process(a.root);
    await svc.whenIdle();
  });
});
