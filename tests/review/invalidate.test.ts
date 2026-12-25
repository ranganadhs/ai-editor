import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { invalidateFrom } from '../../src/review/invalidate';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ProjectMetaSchema, STAGE_NAMES, type ProjectMeta } from '../../src/project/types';

const exists = (path: string) => access(path).then(() => true, () => false);

async function fullProject() {
  const root = await mkdtemp(join(tmpdir(), 'dp-inval-'));
  const p = projectPaths(root);
  const stages = Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: '2026-12-25T10:00:00.000Z' }]));
  const meta: ProjectMeta = { version: 1, viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 5000, glossary: [], stages };
  await writeJson(p.meta, meta);
  await writeJson(p.transcript, { words: [] });
  await writeJson(p.script, { status: 'approved', beats: [] });
  await mkdir(p.voiceDir, { recursive: true });
  await writeFile(join(p.voiceDir, '0.wav'), 'x');
  await writeJson(p.voiceManifest, { beats: [] });
  await writeJson(p.timeMap, { segments: [], totalOutMs: 0 });
  await writeJson(p.zoomPlan, { keyframes: [], crossfades: [] });
  await mkdir(p.framesDir, { recursive: true });
  await writeFile(join(p.framesDir, '000001.jpg'), 'x');
  await writeFile(p.narration, 'x');
  await mkdir(p.outDir, { recursive: true });
  await writeFile(p.final, 'x');
  return { root, p };
}

describe('invalidateFrom', () => {
  it('rewrite removes the script, voice, time map, zoom plan, render and the stage records after it, and keeps the transcript (Review Focus 3)', async () => {
    const { root, p } = await fullProject();
    await invalidateFrom(root, 'rewrite');
    for (const gone of [p.script, p.voiceDir, p.timeMap, p.zoomPlan, p.final, p.framesDir, p.narration]) expect(await exists(gone)).toBe(false);
    expect(await exists(p.transcript)).toBe(true);
    const meta = await readJson(p.meta, ProjectMetaSchema);
    expect(Object.keys(meta.stages)).toEqual(['transcribe']);
  });

  it('voice keeps the script but removes everything after it', async () => {
    const { root, p } = await fullProject();
    await invalidateFrom(root, 'voice');
    expect(await exists(p.script)).toBe(true);
    expect(await exists(p.voiceDir)).toBe(false);
    expect(await exists(p.final)).toBe(false);
    expect(Object.keys((await readJson(p.meta, ProjectMetaSchema)).stages).sort()).toEqual(['rewrite', 'transcribe']);
  });

  it('zoom removes only the zoom plan and the render', async () => {
    const { root, p } = await fullProject();
    await invalidateFrom(root, 'zoom');
    expect(await exists(p.timeMap)).toBe(true);
    expect(await exists(p.voiceDir)).toBe(true);
    expect(await exists(p.zoomPlan)).toBe(false);
    expect(await exists(p.final)).toBe(false);
  });

  it('is harmless when called twice or when none of the files exist', async () => {
    const { root } = await fullProject();
    await invalidateFrom(root, 'rewrite');
    await expect(invalidateFrom(root, 'rewrite')).resolves.toBeUndefined();
    const bare = await mkdtemp(join(tmpdir(), 'dp-inval-bare-'));
    await writeJson(projectPaths(bare).meta, { version: 1, viewport: { width: 1, height: 1, dpr: 1 }, fps: 30, srcDurationMs: 1, glossary: [], stages: {} });
    await expect(invalidateFrom(bare, 'voice')).resolves.toBeUndefined();
  });

  it('never deletes the transcript, even when invalidating from transcribe', async () => {
    const { root, p } = await fullProject();
    await invalidateFrom(root, 'transcribe');
    expect(await exists(p.transcript)).toBe(true);
    expect(Object.keys((await readJson(p.meta, ProjectMetaSchema)).stages)).toEqual([]);
  });
});
