import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../scripts/build-app';
import { PKG_ROOT } from '../../src/config';
import { runCommand } from '../../src/lib/exec';
import { probe } from '../../src/lib/ffmpeg';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ProjectMetaSchema } from '../../src/project/types';
import { startDemoServers } from '../../src/recorder/fixtureServer';
import { runPipelineInApp } from './helpers/renderProject';

const electron = createRequire(import.meta.url)('electron') as unknown as string;
const main = join(PKG_ROOT, 'dist', 'app', 'main.cjs');

/** Starts the built app in `--smoke-record` mode: it opens the Record screen, records the page, stops, and prints the project. */
async function recordInApp(url: string): Promise<string> {
  const projects = await mkdtemp(join(tmpdir(), 'dp-domapp-projects-'));
  const shots = await mkdtemp(join(tmpdir(), 'dp-domapp-shots-'));
  const { stdout, stderr, code } = await new Promise<{ stdout: string; stderr: string; code: number }>((res) => {
    const child = spawn(electron, [main, '--smoke-record', url, '--screenshot-dir', shots], {
      env: { ...process.env, AI_EDITOR_PROJECTS: projects, AI_EDITOR_FAKE_AUDIO: '1' },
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
  const root = (JSON.parse(line.slice(6)) as { root: string | null }).root;
  if (!root) throw new Error('the app did not report a project');
  return root;
}

/** The complete flow through the real app: record a page in its Record screen, then render a zoomed clip inside it. */
describe.skipIf(!process.env.RUN_INTEGRATION)('DOM recording and render inside the built app', () => {
  it('records the demo login page with its DOM, then renders a zoomed shot from the replay', async () => {
    await buildApp(PKG_ROOT);
    const demo = await startDemoServers(join(PKG_ROOT, 'tests', 'recorder', 'fixtures', 'demo-app'));
    try {
      const root = await recordInApp(`${demo.appOrigin}/index.html`);
      const p = projectPaths(root);

      // recorded as a DOM recording at 2x
      const meta = await readJson(p.meta, ProjectMetaSchema);
      expect(meta).toMatchObject({ domRecording: true, viewport: { dpr: 2 } });
      expect(await probe(p.video)).toMatchObject({ width: meta.viewport.width * 2, height: meta.viewport.height * 2 });
      const sessions = JSON.parse(await readFile(p.domSessions, 'utf8')).sessions as { id: string; url: string; startMs: number; endMs: number; replayable: boolean }[];
      expect(sessions.length).toBeGreaterThanOrEqual(1);
      const login = sessions.find((s) => s.url.endsWith('index.html'))!;
      expect(login.replayable).toBe(true);
      expect(Object.keys(JSON.parse(await readFile(p.domAssetIndex, 'utf8'))).some((u) => u.endsWith('/img/logo.png'))).toBe(true);

      // make it render-ready: one beat inside the login page, zoomed 3x
      await mkdir(p.voiceDir, { recursive: true });
      expect((await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2:sample_rate=24000', '-ac', '1', join(p.voiceDir, '0.wav')])).code).toBe(0);
      const lengthMs = Math.min(1200, login.endMs - login.startMs - 400);
      const srcStart = login.startMs + 400;
      await writeJson(p.script, { status: 'approved', beats: [{ id: 0, text: 'Sign in.', srcStart, srcEnd: srcStart + lengthMs, source: 'llm', flags: [] }] });
      await writeJson(p.voiceManifest, { beats: [{ id: 0, file: '0.wav', durationMs: lengthMs }] });
      await writeJson(p.timeMap, { segments: [{ kind: 'beat', beatId: 0, srcStart, srcEnd: srcStart + lengthMs, outStart: 0, outEnd: lengthMs, speed: 1, hold: 0 }], totalOutMs: lengthMs });
      const w = meta.viewport.width;
      const h = meta.viewport.height;
      await writeJson(p.zoomPlan, {
        keyframes: [
          { t: 0, scale: 1, cx: w / 2, cy: h / 2 },
          { t: 300, scale: 3, cx: w * 0.75, cy: h / 2 },
          { t: lengthMs - 300, scale: 3, cx: w * 0.75, cy: h / 2 },
          { t: lengthMs, scale: 1, cx: w / 2, cy: h / 2 },
        ],
        crossfades: [],
      });

      const log = join(await mkdtemp(join(tmpdir(), 'dp-domapp-log-')), 'render.log');
      const result = await runPipelineInApp(electron, [main], root, { ...(process.env as Record<string, string>), AI_EDITOR_DOM_LOG: log }, 'render');
      expect(result.error).toBeUndefined();
      expect(result.ran).toEqual(['render']);
      expect(await probe(p.final)).toMatchObject({ width: w, height: h, videoCodec: 'h264', hasAudio: true });
      const lines = await readFile(log, 'utf8');
      expect(lines).toContain(`SOURCE ${login.id} dom`);
      expect(Number(/served=(\d+)/.exec(lines)?.[1])).toBeGreaterThan(5);
      expect(lines).toMatch(/fellBack=0/);
    } finally {
      await demo.close();
    }
  }, 900_000);
});
