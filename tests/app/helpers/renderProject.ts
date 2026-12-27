import { expect } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFixture } from '../../../scripts/make-fixture';
import { runCommand } from '../../../src/lib/exec';
import { projectPaths } from '../../../src/project/paths';
import { writeJson } from '../../../src/project/store';

/** A recorded fixture with an approved script and two sine-wave "voice" lines: ready for retime, zoom and render. */
export async function renderReadyProject() {
  const root = await mkdtemp(join(tmpdir(), 'dp-inapp-render-'));
  await makeFixture(root);
  const p = projectPaths(root);
  await writeFile(p.events, '');
  await mkdir(p.voiceDir, { recursive: true });
  for (const id of [0, 1]) {
    const r = await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2:sample_rate=24000', '-ac', '1', join(p.voiceDir, `${id}.wav`)]);
    expect(r.code).toBe(0);
  }
  await writeJson(p.script, { status: 'approved', beats: [
    { id: 0, text: 'First.', srcStart: 1000, srcEnd: 4000, source: 'llm', flags: [] },
    { id: 1, text: 'Second.', srcStart: 9000, srcEnd: 12_000, source: 'llm', flags: [] },
  ] });
  await writeJson(p.voiceManifest, { beats: [{ id: 0, file: '0.wav', durationMs: 2000 }, { id: 1, file: '1.wav', durationMs: 2000 }] });
  return { root, p };
}

/** Starts an Electron binary in `--smoke-pipeline` mode and returns its SMOKE line. */
export async function runPipelineInApp(binary: string, args: string[], root: string, env: Record<string, string>, from = 'retime') {
  const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
    const child = spawn(binary, [...args, '--smoke-pipeline', root, '--from', from], { env: { ...env, AI_EDITOR_PROJECTS: tmpdir(), AI_EDITOR_FAKE_AUDIO: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let so = '';
    let se = '';
    child.stdout.on('data', (d) => (so += d));
    child.stderr.on('data', (d) => (se += d));
    child.on('close', (c) => res({ stdout: so, stderr: se, code: c ?? 1 }));
  });
  const line = stdout.split('\n').find((l) => l.startsWith('SMOKE '));
  if (code !== 0 || !line) throw new Error(`app failed (exit ${code}): ${(stderr || stdout).split('\n').slice(-8).join(' | ')}`);
  return JSON.parse(line.slice(6)) as { ran?: string[]; error?: string };
}
