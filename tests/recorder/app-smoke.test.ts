import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildApp } from '../../scripts/build-app';
import { PKG_ROOT } from '../../src/config';
import { probe } from '../../src/lib/ffmpeg';
import { projectPaths } from '../../src/project/paths';
import { readEvents, readJson } from '../../src/project/store';
import { ProjectMetaSchema } from '../../src/project/types';

async function runApp(args: string[], env: Record<string, string> = {}) {
  await buildApp(PKG_ROOT);
  if (!existsSync(join(PKG_ROOT, 'dist', 'app', 'main.cjs'))) throw new Error('app bundle missing: dist/app/main.cjs');
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const projects = await mkdtemp(join(tmpdir(), 'dp-app-projects-'));
  const shots = await mkdtemp(join(tmpdir(), 'dp-app-shots-'));
  const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
    const child = spawn(electron, [join(PKG_ROOT, 'dist', 'app', 'main.cjs'), ...args, '--screenshot-dir', shots], {
      env: { ...process.env, AI_EDITOR_PROJECTS: projects, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let so = '';
    let se = '';
    child.stdout.on('data', (d) => (so += d));
    child.stderr.on('data', (d) => (se += d));
    child.on('close', (c) => res({ stdout: so, stderr: se, code: c ?? 1 }));
  });
  const line = stdout.split('\n').find((l) => l.startsWith('SMOKE '));
  if (code !== 0 || !line) throw new Error(`app failed (exit ${code}): ${(stderr || stdout).split('\n').slice(-8).join(' | ')}`);
  return { result: JSON.parse(line.slice(6)) as Record<string, any>, shots, projects };
}

describe.skipIf(!process.env.RUN_INTEGRATION)('recorder app (real Electron window)', () => {
  it('starts, shows its window, answers recorder:status with running false, and exits 0', async () => {
    const { result, shots } = await runApp(['--smoke']);
    expect(result.status.running).toBe(false);
    expect(result.status.viewport).toEqual({ width: 0, height: 0 }); // the browser view only exists once the Record screen is open
    expect(result.uiTitle).toMatch(/AI Editor/);
    expect(result.heading).toBe('Projects');
    expect((await stat(join(shots, 'idle.png'))).size).toBeGreaterThan(5_000);
  }, 120_000);

  it('records a page through the real UI (URL field, Record, Stop) and produces a valid project', async () => {
    const page = pathToFileURL(resolve(PKG_ROOT, 'tests', 'recorder', 'fixtures', 'page-a.html')).href;
    const { result, shots } = await runApp(['--smoke-record', page], { AI_EDITOR_FAKE_AUDIO: '1' });
    expect(result.root).toBeTruthy();
    const p = projectPaths(result.root);
    const meta = await readJson(p.meta, ProjectMetaSchema);
    expect(meta.srcDurationMs).toBeGreaterThan(1500);
    const events = await readEvents(p.events);
    expect(events.some((e) => e.type === 'navigate' && e.url.endsWith('page-a.html'))).toBe(true);
    expect((await probe(p.video)).videoCodec).toBe('h264');
    expect(result.recordingStatus.running).toBe(true);
    expect(result.recordingStatus.counts.pages).toBeGreaterThanOrEqual(1);
    expect((await stat(join(shots, 'recording.png'))).size).toBeGreaterThan(5_000);
    expect((await stat(join(shots, 'done.png'))).size).toBeGreaterThan(5_000);
  }, 120_000);
});
