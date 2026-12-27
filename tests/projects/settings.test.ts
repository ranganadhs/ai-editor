import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULTS } from '../../src/config';
import { planZoom, ZOOM_PRESETS } from '../../src/core/zoomplan';
import { parseRenderFlags, setProjectSettings } from '../../src/projects/settings';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ProjectMetaSchema, STAGE_NAMES, type ProjectMeta, type RecEvent } from '../../src/project/types';
import { runZoom } from '../../src/stages/zoom';
import { resolveVoice } from '../../src/stages/voice';

const exists = (path: string) => access(path).then(() => true, () => false);
const baseMeta = (extra: Partial<ProjectMeta> = {}): ProjectMeta => ({
  version: 1,
  viewport: { width: 1920, height: 1080, dpr: 1 },
  fps: 30,
  srcDurationMs: 5000,
  glossary: [],
  stages: Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: 'x' }])),
  ...extra,
});
const smallClick: RecEvent = { t: 1000, type: 'click', x: 100, y: 100, box: { x: 50, y: 80, w: 100, h: 40 }, selector: null, text: null };
const vp = { width: 1920, height: 1080 };

const peak = (plan: { keyframes: { scale: number }[] }) => Math.max(...plan.keyframes.map((k) => k.scale));

describe('ZOOM_PRESETS', () => {
  it('match the design addendum', () => {
    expect(ZOOM_PRESETS.subtle).toMatchObject({ maxScale: 1.8, holdMs: 1000 });
    expect(ZOOM_PRESETS.balanced).toEqual({});
    expect(ZOOM_PRESETS.punchy).toMatchObject({ maxScale: 3.0, holdMs: 2000, fallbackScale: 2.0 });
  });

  it('punchy zooms a click harder than balanced, and balanced harder than subtle', () => {
    const scale = (o: object) => peak(planZoom([smallClick], vp, o));
    expect(scale(ZOOM_PRESETS.subtle)).toBeCloseTo(1.8, 1);
    expect(scale(ZOOM_PRESETS.balanced)).toBeCloseTo(2.5, 1);
    expect(scale(ZOOM_PRESETS.punchy)).toBeCloseTo(3, 1);
  });

  it('subtle holds the zoom for a shorter time than punchy', () => {
    const span = (o: object) => {
      const shot = planZoom([smallClick], vp, o).shots![0];
      return shot.t1 - shot.t0;
    };
    expect(span(ZOOM_PRESETS.subtle)).toBeLessThan(span(ZOOM_PRESETS.punchy));
  });
});

describe('runZoom', () => {
  it("uses the project's zoom strength", async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-zoomset-'));
    const p = projectPaths(root);
    await mkdir(join(root, 'raw'), { recursive: true });
    await writeFile(p.events, JSON.stringify(smallClick) + '\n');
    await writeJson(p.timeMap, { segments: [{ kind: 'gap', srcStart: 0, srcEnd: 5000, outStart: 0, outEnd: 5000, speed: 1, hold: 0 }], totalOutMs: 5000 });
    await writeJson(p.meta, baseMeta());
    expect(peak(await runZoom(root))).toBeCloseTo(2.5, 1);
    await writeJson(p.meta, baseMeta({ settings: { zoomStrength: 'punchy' } }));
    expect(peak(await runZoom(root))).toBeCloseTo(3, 1);
  });
});

describe('resolveVoice', () => {
  it('prefers the project voice and falls back to the configured one', () => {
    expect(resolveVoice(baseMeta({ settings: { voice: 'af_bella' } }), DEFAULTS)).toBe('af_bella');
    expect(resolveVoice(baseMeta(), DEFAULTS)).toBe(DEFAULTS.ttsVoice);
  });
});

describe('setProjectSettings', () => {
  async function project() {
    const root = await mkdtemp(join(tmpdir(), 'dp-settings-'));
    const p = projectPaths(root);
    await writeJson(p.meta, baseMeta());
    await writeJson(p.script, { status: 'approved', beats: [] });
    await writeJson(p.timeMap, { segments: [], totalOutMs: 0 });
    await writeJson(p.zoomPlan, { keyframes: [], crossfades: [] });
    await mkdir(p.voiceDir, { recursive: true });
    await writeFile(join(p.voiceDir, '0.wav'), 'x');
    await mkdir(p.outDir, { recursive: true });
    await writeFile(p.final, 'x');
    return { root, p };
  }

  it('a changed zoom strength invalidates zoom and render only', async () => {
    const { root, p } = await project();
    const meta = await setProjectSettings(root, { zoomStrength: 'punchy' });
    expect(meta.settings).toEqual({ zoomStrength: 'punchy' });
    expect(await exists(p.zoomPlan)).toBe(false);
    expect(await exists(p.final)).toBe(false);
    expect(await exists(p.timeMap)).toBe(true);
    expect(await exists(p.voiceDir)).toBe(true);
    expect(Object.keys((await readJson(p.meta, ProjectMetaSchema)).stages).sort()).toEqual(['retime', 'rewrite', 'transcribe', 'voice']);
  });

  it('a changed voice invalidates voice and everything after it', async () => {
    const { root, p } = await project();
    await setProjectSettings(root, { voice: 'af_bella' });
    expect(await exists(p.voiceDir)).toBe(false);
    expect(await exists(p.timeMap)).toBe(false);
    expect(await exists(p.script)).toBe(true);
  });

  it('source and quality are saved', async () => {
    const { root } = await project();
    const meta = await setProjectSettings(root, { source: 'pixel', quality: 'high' });
    expect(meta.settings).toEqual({ source: 'pixel', quality: 'high' });
  });

  it('changing quality or source discards the render but keeps the transcript, script and zoom plan', async () => {
    for (const patch of [{ quality: 'high' as const }, { source: 'pixel' as const }]) {
      const { root, p } = await project();
      await setProjectSettings(root, patch);
      expect(await exists(p.final)).toBe(false);
      expect(await exists(p.zoomPlan)).toBe(true);
      expect(await exists(p.timeMap)).toBe(true);
      expect(await exists(p.script)).toBe(true);
      expect(Object.keys((await readJson(p.meta, ProjectMetaSchema)).stages)).not.toContain('render');
    }
  });

  it('turning the spotlight on re-plans the camera (so older projects get their shots) but keeps the script and timing', async () => {
    const { root, p } = await project();
    const meta = await setProjectSettings(root, { spotlight: true });
    expect(meta.settings?.spotlight).toBe(true);
    expect(await exists(p.final)).toBe(false);
    expect(await exists(p.zoomPlan)).toBe(false);
    expect(await exists(p.timeMap)).toBe(true);
    expect(await exists(p.script)).toBe(true);
  });

  it('keeps the previous clip while re-rendering when keepFinal is set', async () => {
    const { root, p } = await project();
    await setProjectSettings(root, { quality: 'high' }, { keepFinal: true });
    expect(await exists(p.final)).toBe(true);
  });

  it('an unknown source value is rejected', async () => {
    const { root } = await project();
    await expect(setProjectSettings(root, { source: 'dom' } as never)).rejects.toThrow();
  });

  it('an unchanged setting invalidates nothing', async () => {
    const { root, p } = await project();
    await setProjectSettings(root, { zoomStrength: 'punchy' });
    await writeJson(p.zoomPlan, { keyframes: [], crossfades: [] });
    await writeFile(p.final, 'x');
    await setProjectSettings(root, { zoomStrength: 'punchy' });
    expect(await exists(p.zoomPlan)).toBe(true);
    expect(await exists(p.final)).toBe(true);
  });

  it('setting balanced when nothing was set is not a change', async () => {
    const { root, p } = await project();
    await setProjectSettings(root, { zoomStrength: 'balanced' });
    expect(await exists(p.zoomPlan)).toBe(true);
  });

  it('merges with existing settings', async () => {
    const { root } = await project();
    await setProjectSettings(root, { zoomStrength: 'subtle' });
    const meta = await setProjectSettings(root, { voice: 'af_bella' });
    expect(meta.settings).toEqual({ zoomStrength: 'subtle', voice: 'af_bella' });
  });

  it('rejects an invalid value without touching project.json', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-set-bad-'));
    const p = projectPaths(root);
    await writeJson(p.meta, baseMeta());
    await expect(setProjectSettings(root, { zoomStrength: 'extreme' } as never)).rejects.toThrow();
    expect((await readJson(p.meta, ProjectMetaSchema)).settings?.zoomStrength).toBeUndefined();
  });
});

describe('parseRenderFlags', () => {
  it('no flags means no change', () => {
    expect(parseRenderFlags({})).toEqual({ ok: true, patch: {} });
  });
  it('accepts the documented values', () => {
    expect(parseRenderFlags({ source: 'pixel', quality: 'high' })).toEqual({ ok: true, patch: { source: 'pixel', quality: 'high' } });
    expect(parseRenderFlags({ source: 'auto', quality: 'standard' })).toEqual({ ok: true, patch: { source: 'auto', quality: 'standard' } });
  });
  it('reads --spotlight on|off', () => {
    expect(parseRenderFlags({ spotlight: 'on' })).toEqual({ ok: true, patch: { spotlight: true } });
    expect(parseRenderFlags({ spotlight: 'off' })).toEqual({ ok: true, patch: { spotlight: false } });
    expect(parseRenderFlags({ spotlight: 'dim' })).toEqual({ ok: false, message: "--spotlight must be on or off (got 'dim')" });
  });
  it('names the flag and the allowed values when a value is wrong', () => {
    expect(parseRenderFlags({ quality: 'ultra' })).toEqual({ ok: false, message: "--quality must be standard or high (got 'ultra')" });
    expect(parseRenderFlags({ source: 'dom' })).toEqual({ ok: false, message: "--source must be auto or pixel (got 'dom')" });
  });
});
