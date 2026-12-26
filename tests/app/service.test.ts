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
