import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listProjects, projectStatus } from '../../src/projects/index';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta } from '../../src/project/types';

const meta = (extra: Partial<ProjectMeta> = {}): ProjectMeta => ({
  version: 1,
  viewport: { width: 1280, height: 720, dpr: 1 },
  fps: 30,
  srcDurationMs: 4200,
  glossary: [],
  stages: {},
  ...extra,
});

async function folder(base: string, id: string, steps: { meta?: object | string; session?: object; transcript?: boolean; script?: 'draft' | 'approved'; final?: boolean; frames?: boolean }) {
  const root = join(base, id);
  const p = projectPaths(root);
  await mkdir(join(root, 'raw'), { recursive: true });
  if (steps.meta !== undefined) {
    if (typeof steps.meta === 'string') await writeFile(p.meta, steps.meta);
    else await writeJson(p.meta, steps.meta);
  }
  if (steps.session) await writeFile(join(root, 'raw', 'session.json'), JSON.stringify(steps.session));
  if (steps.frames) await writeFile(join(root, 'raw', 'frames.jsonl'), '{"t":0,"file":"frames/000001.jpg"}\n');
  if (steps.transcript) await writeJson(p.transcript, { words: [] });
  if (steps.script) await writeJson(p.script, { status: steps.script, beats: [] });
  if (steps.final) {
    await mkdir(p.outDir, { recursive: true });
    await writeFile(p.final, 'x');
  }
  return root;
}

describe('projectStatus', () => {
  it('walks through every state', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-status-'));
    expect(await projectStatus(await folder(base, 'a', { frames: true }))).toBe('needs-recovery');
    expect(await projectStatus(await folder(base, 'b', { meta: meta() }))).toBe('recorded');
    expect(await projectStatus(await folder(base, 'c', { meta: meta(), transcript: true }))).toBe('transcript-review');
    expect(await projectStatus(await folder(base, 'd', { meta: meta(), transcript: true, script: 'draft' }))).toBe('script-review');
    expect(await projectStatus(await folder(base, 'e', { meta: meta(), transcript: true, script: 'approved', final: true }))).toBe('ready');
    expect(await projectStatus(await folder(base, 'f', { meta: meta(), transcript: true, script: 'approved' }))).toBe('incomplete');
  });

  it('a corrupt project.json gives incomplete instead of throwing', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-status-'));
    expect(await projectStatus(await folder(base, 'bad', { meta: '{ not json' }))).toBe('incomplete');
  });
});

describe('listProjects', () => {
  it('lists newest first with name, duration and status', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-list-'));
    await folder(base, '2026-12-24-0900-older-demo', { meta: meta({ name: 'Older demo' }), session: { clockStartEpochMs: Date.UTC(2026, 11, 24, 9) } });
    await folder(base, '2026-12-25-1000-newer-demo', {
      meta: meta({ name: 'Newer demo', srcDurationMs: 61_000 }),
      session: { clockStartEpochMs: Date.UTC(2026, 11, 25, 10) },
      transcript: true,
    });
    const list = await listProjects(base);
    expect(list.map((x) => x.name)).toEqual(['Newer demo', 'Older demo']);
    expect(list[0]).toMatchObject({ id: '2026-12-25-1000-newer-demo', srcDurationMs: 61_000, status: 'transcript-review', createdAt: new Date(Date.UTC(2026, 11, 25, 10)).toISOString() });
    expect(list[0].root).toBe(join(base, '2026-12-25-1000-newer-demo'));
  });

  it('falls back to the session name, then to the folder slug', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-list-'));
    await folder(base, '2026-12-25-1000-from-session', { meta: meta(), session: { name: 'Session name', clockStartEpochMs: 1_800_000_000_000 } });
    await folder(base, '2026-12-25-1100-just-a-slug', { meta: meta() });
    const names = (await listProjects(base)).map((x) => x.name).sort();
    expect(names).toEqual(['Session name', 'just a slug']);
  });

  it('a recoverable recording appears with status needs-recovery and no duration', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-list-'));
    await folder(base, '2026-12-25-1000-crashed', { frames: true, session: { name: 'Crashed one', clockStartEpochMs: 1_800_000_000_000 } });
    const [x] = await listProjects(base);
    expect(x).toMatchObject({ name: 'Crashed one', status: 'needs-recovery', srcDurationMs: null });
  });

  it('a corrupt project.json is listed as incomplete', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-list-'));
    await folder(base, '2026-12-25-1000-broken', { meta: '{ nope' });
    expect((await listProjects(base))[0].status).toBe('incomplete');
  });

  it('ignores stray folders and files, and a missing base folder gives an empty list', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-list-'));
    await mkdir(join(base, 'random-folder'));
    await writeFile(join(base, 'notes.txt'), 'x');
    expect(await listProjects(base)).toEqual([]);
    expect(await listProjects(join(base, 'does-not-exist'))).toEqual([]);
  });
});
