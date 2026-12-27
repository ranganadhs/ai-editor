import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { rm } from 'node:fs/promises';
import { buildRender } from '../../scripts/build-render';
import { PKG_ROOT } from '../config';
import type { RenderJob } from '../core/compositor';
import { remapEvents } from '../core/timemap';
import { buildNarrationTrack, extractFrames } from '../lib/ffmpeg';
import { readDomSessions } from '../project/dom';
import { projectPaths } from '../project/paths';
import { readEvents, readJson, writeJson } from '../project/store';
import {
  ProjectMetaSchema,
  type ProjectMeta,
  TimeMapSchema,
  VoiceManifestSchema,
  ZoomPlanSchema,
} from '../project/types';

export interface RenderBundleDeps {
  isElectron: boolean;
  pkgRoot: string;
  exists: (path: string) => boolean;
  build: (root: string) => Promise<string>;
}

/**
 * Where the render window's code is. Run from the command line, it is rebuilt each time (edits are never ignored).
 * Inside the app, esbuild cannot run from the bundled main process, so the bundle built by `npm run build:render`
 * (and by `npm run app` / `npm run package`) is used.
 */
export async function renderBundleDir(d: RenderBundleDeps): Promise<string> {
  if (!d.isElectron) return d.build(d.pkgRoot);
  const dir = join(d.pkgRoot, 'dist', 'render');
  if (!d.exists(join(dir, 'main.cjs'))) throw new Error('The render bundle is missing; run: npm run build:render');
  return dir;
}

export interface ElectronBinaryDeps {
  isElectron: boolean;
  /** True when started as `electron script.js` (the dev app); false for a packaged app. */
  defaultApp: boolean;
  pkgRoot: string;
  execPath: string;
  readFile: (path: string) => string;
  requireElectron: () => string;
}

/**
 * The binary that runs the hidden render window. From the command line that is the npm `electron` package; in the dev
 * app it is the binary already running; a packaged app cannot be told to run a script, so it uses the checkout's own.
 */
export function resolveElectronBinary(d: ElectronBinaryDeps): string {
  if (d.isElectron && d.defaultApp) return d.execPath;
  try {
    if (!d.isElectron) return d.requireElectron();
    const rel = d.readFile(join(d.pkgRoot, 'node_modules', 'electron', 'path.txt')).trim();
    return join(d.pkgRoot, 'node_modules', 'electron', 'dist', rel);
  } catch {
    throw new Error('electron is not installed; run: npm install');
  }
}

function electronBinary(): string {
  return resolveElectronBinary({
    isElectron: !!process.versions.electron,
    defaultApp: !!process.defaultApp,
    pkgRoot: PKG_ROOT,
    execPath: process.execPath,
    readFile: (p) => readFileSync(p, 'utf8'),
    requireElectron: () => createRequire(import.meta.url)('electron') as unknown as string,
  });
}

/** `PROGRESS 120 360` -> 0.333 */
export function parseRenderProgress(line: string): number | null {
  const m = line.match(/^PROGRESS (\d+) (\d+)$/);
  if (!m || Number(m[2]) === 0) return null;
  return Number(m[1]) / Number(m[2]);
}

/** Output scale from the project's quality setting, and the recorded frames' scale from the recording's dpr. */
export function renderScales(meta: ProjectMeta): { outScale: number; srcScale: number } {
  return { outScale: meta.settings?.quality === 'high' ? 2 : 1, srcScale: meta.viewport.dpr };
}

/** Pixel size of the recorded video: the view in CSS pixels times the recording's dpr. */
export function sourceFrameSize(meta: ProjectMeta): { width: number; height: number } {
  return { width: meta.viewport.width * meta.viewport.dpr, height: meta.viewport.height * meta.viewport.dpr };
}

export function renderSource(meta: ProjectMeta): 'auto' | 'pixel' {
  return meta.settings?.source ?? 'auto';
}

/** The recorded pages for the render, or null for a project without a DOM recording (it renders from the video alone). */
export async function loadRenderDom(root: string, meta: ProjectMeta): Promise<RenderJob['dom']> {
  if (meta.domRecording !== true) return null;
  const sessions = await readDomSessions(root);
  return sessions ? { dir: projectPaths(root).domDir, sessions } : null;
}

export async function runRender(
  root: string,
  report?: (fraction: number | null, detail?: string) => void,
  signal?: AbortSignal,
  /** Receives the render's own log lines (which page sessions used the replay, how many frames it served). */
  log?: (line: string) => void,
): Promise<string> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const timeMap = await readJson(p.timeMap, TimeMapSchema);
  const zoomPlan = await readJson(p.zoomPlan, ZoomPlanSchema);
  const manifest = await readJson(p.voiceManifest, VoiceManifestSchema);
  const events = remapEvents(await readEvents(p.events), timeMap);

  const srcFrameCount = await extractFrames(p.video, p.framesDir, sourceFrameSize(meta), meta.fps);
  if (srcFrameCount === 0) throw new Error(`no frames could be extracted from ${p.video}`);
  await buildNarrationTrack({
    manifest,
    timeMap,
    totalOutMs: timeMap.totalOutMs,
    voiceDir: p.voiceDir,
    outPath: p.narration,
  });

  const job: RenderJob = {
    viewport: { width: meta.viewport.width, height: meta.viewport.height },
    fps: meta.fps,
    totalOutMs: timeMap.totalOutMs,
    srcFrameCount,
    timeMap,
    zoomPlan,
    events,
    framesDir: p.framesDir,
    ...renderScales(meta),
    source: renderSource(meta),
    spotlight: meta.settings?.spotlight === true,
    dom: await loadRenderDom(root, meta),
  };
  await writeJson(p.renderJob, job);

  const bundleDir = await renderBundleDir({ isElectron: !!process.versions.electron, pkgRoot: PKG_ROOT, exists: existsSync, build: buildRender });

  const { mkdir } = await import('node:fs/promises');
  await mkdir(p.outDir, { recursive: true });
  const child = spawn(
    electronBinary(),
    [resolve(bundleDir, 'main.cjs'), '--job', p.renderJob, '--out', p.final, '--audio', p.narration],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  let stderr = '';
  let pending = '';
  child.stderr.on('data', (d) => {
    stderr += d;
    pending += String(d);
    const lines = pending.split(/[\r\n]+/);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      const f = parseRenderProgress(line);
      if (f !== null) report?.(f, 'rendering frames');
      else if (line.startsWith('SOURCE ') || line.startsWith('DOM ')) log?.(line);
    }
  });
  const onAbort = () => child.kill('SIGTERM');
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const code: number = await new Promise((res) => {
    child.on('error', (err) => {
      stderr += `could not start electron: ${err.message}`;
      res(127);
    });
    child.on('close', (c) => res(c ?? 1));
  });
  signal?.removeEventListener('abort', onAbort);
  if (signal?.aborted) throw new Error('cancelled');
  if (code !== 0) {
    throw new Error(`render failed (exit ${code}): ${stderr.trim().split('\n').slice(-6).join(' | ')}`);
  }
  // the extracted frames are large (twice the view in each direction); a re-render extracts them again
  await rm(p.framesDir, { recursive: true, force: true });
  return p.final;
}
