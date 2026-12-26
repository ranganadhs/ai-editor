import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPreview } from '../../src/review/preview';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta, Script, TimeMap, ZoomPlan } from '../../src/project/types';

const meta: ProjectMeta = { version: 1, viewport: { width: 1920, height: 1080, dpr: 1 }, fps: 30, srcDurationMs: 9000, glossary: [], stages: {}, settings: { zoomStrength: 'punchy' } };
const seg = (beatId: number, outStart: number, outEnd: number) => ({ kind: 'beat' as const, beatId, srcStart: outStart, srcEnd: outEnd, outStart, outEnd, speed: 1, hold: 0 });
const script: Script = {
  status: 'approved',
  beats: [0, 1, 2].map((id) => ({ id, text: `Line ${id}.`, srcStart: id * 3000, srcEnd: id * 3000 + 2000, source: 'llm' as const, flags: [] })),
};
const timeMap: TimeMap = {
  segments: [seg(0, 0, 2000), { kind: 'gap', srcStart: 2000, srcEnd: 3000, outStart: 2000, outEnd: 3000, speed: 1, hold: 0 }, seg(1, 3000, 5000), seg(2, 5000, 8000)],
  totalOutMs: 8000,
};
const c = { cx: 960, cy: 540 };
const zoomPlan: ZoomPlan = {
  keyframes: [
    { t: 600, scale: 1, ...c }, { t: 1000, scale: 2.2, cx: 1, cy: 1 }, { t: 2500, scale: 2.2, cx: 1, cy: 1 }, { t: 3000, scale: 1, ...c },
    { t: 4600, scale: 1, ...c }, { t: 5000, scale: 1.8, cx: 1, cy: 1 }, { t: 5300, scale: 2.4, cx: 2, cy: 2 }, { t: 7000, scale: 1, ...c },
  ],
  crossfades: [{ t: 6000, durationMs: 250 }],
};

async function project(withPlan = true) {
  const root = await mkdtemp(join(tmpdir(), 'dp-prev-'));
  const p = projectPaths(root);
  await writeJson(p.meta, meta);
  await writeJson(p.script, script);
  await writeJson(p.timeMap, timeMap);
  if (withPlan) await writeJson(p.zoomPlan, zoomPlan);
  return root;
}

describe('getPreview', () => {
  it('lists lines in order without overlap, one zoom per move-in (max scale), and the crossfades', async () => {
    const pv = await getPreview(await project());
    expect(pv.lines.map((l) => [l.id, l.text, l.startMs, l.endMs])).toEqual([[0, 'Line 0.', 0, 2000], [1, 'Line 1.', 3000, 5000], [2, 'Line 2.', 5000, 8000]]);
    expect(pv.zooms).toEqual([{ t: 1000, scale: 2.2 }, { t: 5000, scale: 2.4 }]);
    expect(pv.crossfades).toEqual([{ t: 6000, durationMs: 250 }]);
    expect(pv).toMatchObject({ durationMs: 8000, zoomStrength: 'punchy', fps: 30, resolution: { width: 1920, height: 1080 }, sizeBytes: null });
  });

  it('the resolution follows the quality setting', async () => {
    const root = await project();
    await writeJson(projectPaths(root).meta, { ...meta, settings: { ...meta.settings, quality: 'high' } });
    expect((await getPreview(root)).resolution).toEqual({ width: 3840, height: 2160 });
  });

  it('says which step is missing when the clip has not been planned', async () => {
    await expect(getPreview(await project(false))).rejects.toThrow('Make the clip first.');
  });
});
