import { describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PKG_ROOT } from '../src/config';
import { projectPaths } from '../src/project/paths';
import { writeJson } from '../src/project/store';
import { STAGE_NAMES, type ProjectMeta, type Transcript } from '../src/project/types';

const cli = (args: string[]) =>
  new Promise<{ code: number; out: string }>((res) => {
    execFile('npx', ['tsx', 'src/cli.ts', ...args], { cwd: PKG_ROOT }, (err, stdout, stderr) =>
      res({ code: err ? ((err as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });

const transcript: Transcript = {
  words: [
    { text: 'add', start: 0, end: 300, confidence: 0.9 },
    { text: 'a', start: 320, end: 400, confidence: 0.9 },
    { text: 'costumer.', start: 420, end: 900, confidence: 0.38 },
  ],
};

async function project() {
  const base = await mkdtemp(join(tmpdir(), 'dp-cli-'));
  const root = join(base, '2026-12-25-1000-demo-one');
  const p = projectPaths(root);
  const meta: ProjectMeta = {
    version: 1,
    name: 'Demo one',
    viewport: { width: 1280, height: 720, dpr: 1 },
    fps: 30,
    srcDurationMs: 65_000,
    glossary: [],
    stages: Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: 'x' }])),
  };
  await writeJson(p.meta, meta);
  await writeJson(p.transcript, transcript);
  await mkdir(join(root, 'raw'), { recursive: true });
  await writeFile(p.events, JSON.stringify({ t: 500, type: 'click', x: 1, y: 1, box: null, selector: null, text: 'Add customer' }) + '\n');
  return { base, root };
}

describe('cli review commands', () => {
  it('transcript prints unsure words in brackets with suggestions', async () => {
    const { root } = await project();
    const r = await cli(['transcript', root]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('[costumer. 38%]');
    expect(r.out).toContain('customer (screen)');
  }, 60_000);

  it('fix changes every similar word and reports the count', async () => {
    const { root } = await project();
    const r = await cli(['fix', root, 'costumer', 'customer']);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/changed 1 word/);
    const after = await cli(['transcript', root]);
    expect(after.out).toContain('customer.');
    expect(after.out).not.toContain('[costumer.');
  }, 90_000);

  it('fix with no match exits non-zero and says so', async () => {
    const { root } = await project();
    const r = await cli(['fix', root, 'nothinglikethis', 'x']);
    expect(r.code).not.toBe(0);
    expect(r.out).toMatch(/no word like "nothinglikethis"/);
  }, 60_000);

  it('projects lists status and duration', async () => {
    const { base } = await project();
    const r = await cli(['projects', base]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/transcript-review\s+1:05\s+Demo one/);
  }, 60_000);

  it('projects on an empty folder says so', async () => {
    const empty = await mkdtemp(join(tmpdir(), 'dp-cli-empty-'));
    expect((await cli(['projects', empty])).out).toMatch(/no projects/i);
  }, 60_000);
});

describe('cli process render flags', () => {
  const metaOf = async (root: string) => JSON.parse(await readFile(projectPaths(root).meta, 'utf8')) as ProjectMeta;

  it('an invalid --quality exits with an error and changes nothing', async () => {
    const { root } = await project();
    const before = await readFile(projectPaths(root).meta, 'utf8');
    const r = await cli(['process', root, '--quality', 'ultra']);
    expect(r.code).toBe(2);
    expect(r.out).toContain("--quality must be standard or high (got 'ultra')");
    expect(await readFile(projectPaths(root).meta, 'utf8')).toBe(before);
  });

  it('an invalid --source exits with an error and changes nothing', async () => {
    const { root } = await project();
    const before = await readFile(projectPaths(root).meta, 'utf8');
    const r = await cli(['process', root, '--source', 'dom']);
    expect(r.code).toBe(2);
    expect(await readFile(projectPaths(root).meta, 'utf8')).toBe(before);
  });

  it('valid flags are saved to the project before the pipeline starts', async () => {
    const { root } = await project();
    await cli(['process', root, '--quality', 'high', '--source', 'pixel']); // the pipeline itself may fail on this stub project
    expect((await metaOf(root)).settings).toEqual({ quality: 'high', source: 'pixel' });
  });
});
