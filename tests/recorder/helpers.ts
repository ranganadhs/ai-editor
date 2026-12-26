import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildRecorder } from '../../scripts/build-recorder';
import { PKG_ROOT } from '../../src/config';

export const fixtures = resolve(PKG_ROOT, 'tests', 'recorder', 'fixtures');

export interface HarnessResult {
  root: string;
  elapsedMs: number;
  notices: { kind: string; message: string }[];
  page: Record<string, unknown>;
}

/** Records a scripted scenario in a real Electron window (src/recorder/harness.ts) and returns what it printed. */
export async function runHarness(scenario: string): Promise<HarnessResult> {
  const bundle = await buildRecorder(PKG_ROOT);
  const electron = createRequire(import.meta.url)('electron') as unknown as string;
  const out = await mkdtemp(join(tmpdir(), `dp-harness-${scenario}-`));
  const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
    const child = spawn(electron, [join(bundle, 'harness.cjs'), '--scenario', scenario, '--out', out, '--fixtures', fixtures], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let so = '';
    let se = '';
    child.stdout.on('data', (d) => (so += d));
    child.stderr.on('data', (d) => (se += d));
    child.on('close', (c) => res({ stdout: so, stderr: se, code: c ?? 1 }));
  });
  const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
  if (code !== 0 || !line) throw new Error(`harness ${scenario} failed (exit ${code}): ${(stderr || stdout).split('\n').slice(-8).join(' | ')}`);
  return JSON.parse(line.slice(7)) as HarnessResult;
}
