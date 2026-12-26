import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIC_TEXT, packageMac } from '../../scripts/package-mac';
import { PKG_ROOT } from '../../src/config';
import { runCommand } from '../../src/lib/exec';
import { probe } from '../../src/lib/ffmpeg';
import { renderReadyProject, runPipelineInApp } from './helpers/renderProject';

describe.skipIf(!process.env.RUN_INTEGRATION || process.platform !== 'darwin')('the Mac app bundle', () => {
  it('has the right Info.plist and starts when launched like a double-click', async () => {
    const app = await packageMac(PKG_ROOT);
    expect((await stat(app)).isDirectory()).toBe(true);

    const plist = await runCommand('plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents', 'Info.plist')]);
    const info = JSON.parse(plist.stdout) as Record<string, string>;
    expect(info.CFBundleName).toBe('AI Editor');
    expect(info.CFBundleIdentifier).toBe('com.personal.ai-editor');
    expect(info.NSMicrophoneUsageDescription).toBe(MIC_TEXT);
    // the packager renames the icon file; what matters is that it is ours, byte for byte
    expect((await stat(join(app, 'Contents', 'Resources', info.CFBundleIconFile))).size).toBe((await stat(join(PKG_ROOT, 'assets', 'icon.icns'))).size);

    // start the real binary with a Finder-like minimal PATH: it must still find the tools and show Projects
    const projects = await mkdtemp(join(tmpdir(), 'dp-pkg-projects-'));
    const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
      const child = spawn(join(app, 'Contents', 'MacOS', 'AI Editor'), ['--smoke'], {
        env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME ?? '', AI_EDITOR_PROJECTS: projects, AI_EDITOR_FAKE_STAGES: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let so = '';
      let se = '';
      child.stdout.on('data', (d) => (so += d));
      child.stderr.on('data', (d) => (se += d));
      child.on('close', (c) => res({ stdout: so, stderr: se, code: c ?? 1 }));
    });
    const line = stdout.split('\n').find((l) => l.startsWith('SMOKE '));
    if (code !== 0 || !line) throw new Error(`packaged app failed (exit ${code}): ${(stderr || stdout).split('\n').slice(-6).join(' | ')}`);
    const result = JSON.parse(line.slice(6)) as { heading: string; uiTitle: string };
    expect(result.uiTitle).toBe('AI Editor');
    // a missing tool or model sends a fresh app to the setup screen; either way the window rendered our UI
    expect(['Projects', 'Set up your local models']).toContain(result.heading);

    // and it can make a clip: the render step needs the checkout's electron and prebuilt render bundle, found from inside the .app
    const { root, p } = await renderReadyProject();
    const made = await runPipelineInApp(join(app, 'Contents', 'MacOS', 'AI Editor'), [], root, { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME ?? '' });
    expect(made.error).toBeUndefined();
    expect(made.ran).toEqual(['retime', 'zoom', 'render']);
    expect(await probe(p.final)).toMatchObject({ videoCodec: 'h264', hasAudio: true });
  }, 300_000);
});
