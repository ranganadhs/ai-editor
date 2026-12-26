import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { buildRender } from '../../scripts/build-render';
import { PKG_ROOT } from '../config';
import type { RenderJob } from '../core/compositor';
import { remapEvents } from '../core/timemap';
import { buildNarrationTrack, extractFrames } from '../lib/ffmpeg';
import { projectPaths } from '../project/paths';
import { readEvents, readJson, writeJson } from '../project/store';
import {
  ProjectMetaSchema,
  TimeMapSchema,
  VoiceManifestSchema,
  ZoomPlanSchema,
} from '../project/types';

function electronBinary(): string {
  // inside the app, `require('electron')` is the API, not a path: the running binary is the one to start
  if (process.versions.electron) return process.execPath;
  try {
    return createRequire(import.meta.url)('electron') as unknown as string;
  } catch {
    throw new Error('electron is not installed; run: npm install');
  }
}

/** `PROGRESS 120 360` -> 0.333 */
export function parseRenderProgress(line: string): number | null {
  const m = line.match(/^PROGRESS (\d+) (\d+)$/);
  if (!m || Number(m[2]) === 0) return null;
  return Number(m[1]) / Number(m[2]);
}

export async function runRender(
  root: string,
  report?: (fraction: number | null, detail?: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const timeMap = await readJson(p.timeMap, TimeMapSchema);
  const zoomPlan = await readJson(p.zoomPlan, ZoomPlanSchema);
  const manifest = await readJson(p.voiceManifest, VoiceManifestSchema);
  const events = remapEvents(await readEvents(p.events), timeMap);

  const srcFrameCount = await extractFrames(p.video, p.framesDir, meta.viewport, meta.fps);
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
  };
  await writeJson(p.renderJob, job);

  const bundleDir = await buildRender(PKG_ROOT); // fast, and means edits to src/render are never ignored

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
  return p.final;
}
