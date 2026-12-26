import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import { STAGE_NAMES, type ProjectMeta } from '../../src/project/types';
import { setProjectSettings } from '../../src/projects/settings';
import { invalidateFrom } from '../../src/review/invalidate';

const exists = (p: string) => access(p).then(() => true, () => false);
async function done() {
  const root = await mkdtemp(join(tmpdir(), 'dp-keep-'));
  const p = projectPaths(root);
  const meta: ProjectMeta = { version: 1, viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 1, glossary: [], stages: Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: 'x' }])) };
  await writeJson(p.meta, meta);
  await writeJson(p.zoomPlan, { keyframes: [], crossfades: [] });
  await mkdir(p.outDir, { recursive: true });
  await writeFile(p.final, 'CLIP');
  return { root, p };
}

describe('keeping the finished clip while it is re-rendered', () => {
  it('invalidateFrom with keepFinal drops the plan but not final.mp4', async () => {
    const { root, p } = await done();
    await invalidateFrom(root, 'zoom', { keepFinal: true });
    expect(await exists(p.zoomPlan)).toBe(false);
    expect(await exists(p.final)).toBe(true);
  });
  it('without it the clip is removed as before', async () => {
    const { root, p } = await done();
    await invalidateFrom(root, 'zoom');
    expect(await exists(p.final)).toBe(false);
  });
  it('setProjectSettings can change the zoom strength and keep the clip', async () => {
    const { root, p } = await done();
    await setProjectSettings(root, { zoomStrength: 'punchy' }, { keepFinal: true });
    expect(await exists(p.zoomPlan)).toBe(false);
    expect(await exists(p.final)).toBe(true);
  });
});
