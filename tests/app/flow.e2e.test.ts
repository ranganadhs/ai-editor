import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../scripts/build-app';
import { PKG_ROOT } from '../../src/config';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta, Transcript } from '../../src/project/types';

const meta = (name: string): ProjectMeta => ({ version: 1, name, viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 9000, glossary: [{ term: 'Acme Dashboard' }], stages: {} });
const heard = (): Transcript => ({
  words: [
    ['Today', 0.95], ['I', 0.97], ['will', 0.96], ['add', 0.9], ['a', 0.9], ['costumer', 0.35], ['in', 0.95], ['the', 0.95], ['dashboard.', 0.9],
  ].map(([text, confidence], i) => ({ text: text as string, start: i * 450, end: i * 450 + 400, confidence: confidence as number })),
});

describe.skipIf(!process.env.RUN_INTEGRATION)('the whole flow through the real window', () => {
  it('walks Home, Check what we heard, Check the script and Export without a console error', async () => {
    await buildApp(PKG_ROOT);
    const projects = await mkdtemp(join(tmpdir(), 'dp-flow-projects-'));
    const shots = await mkdtemp(join(tmpdir(), 'dp-flow-shots-'));
    const a = projectPaths(join(projects, '2026-12-26-1000-add-a-customer'));
    await writeJson(a.meta, meta('Add a customer'));
    await writeJson(a.transcript, heard());
    const b = projectPaths(join(projects, '2026-12-25-0900-older-demo'));
    await writeJson(b.meta, meta('Older demo'));

    const electron = createRequire(import.meta.url)('electron') as unknown as string;
    const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
      const child = spawn(electron, [join(PKG_ROOT, 'dist', 'app', 'main.cjs'), '--smoke-flow', '--screenshot-dir', shots], {
        env: { ...process.env, AI_EDITOR_PROJECTS: projects, AI_EDITOR_FAKE_STAGES: '1', AI_EDITOR_FAKE_AUDIO: '1' },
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
    const result = JSON.parse(line.slice(6)) as { screens: { name: string; heading: string }[]; consoleErrors: string[] };
    expect(result.screens.map((s) => s.heading)).toEqual(['Projects', 'Models', 'Projects', 'Check what we heard', 'Check the script', 'Export']);
    expect(result.consoleErrors).toEqual([]);
    for (const f of ['flow-1-home', 'flow-1b-models', 'flow-2-heard', 'flow-2b-fix', 'flow-3-script', 'flow-4-export']) {
      expect((await stat(join(shots, `${f}.png`))).size, f).toBeGreaterThan(5_000);
    }
    console.log(`screenshots in ${shots}`);
  }, 240_000);
});
