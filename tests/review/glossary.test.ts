import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addGlossaryTerm, removeGlossaryTerm } from '../../src/review/glossary';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ProjectMetaSchema, STAGE_NAMES, type GlossaryEntry, type ProjectMeta } from '../../src/project/types';

const exists = (path: string) => access(path).then(() => true, () => false);

async function project(glossary: GlossaryEntry[] = []) {
  const root = await mkdtemp(join(tmpdir(), 'dp-gloss-'));
  const p = projectPaths(root);
  const meta: ProjectMeta = {
    version: 1,
    viewport: { width: 1280, height: 720, dpr: 1 },
    fps: 30,
    srcDurationMs: 5000,
    glossary,
    stages: Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: 'x' }])),
  };
  await writeJson(p.meta, meta);
  await mkdir(p.voiceDir, { recursive: true });
  await writeFile(join(p.voiceDir, '0.wav'), 'x');
  await writeJson(p.script, { status: 'approved', beats: [] });
  return { root, p };
}

describe('glossary editing', () => {
  it('adds a new term and keeps the others', async () => {
    const { root } = await project([{ term: 'Acme Dashboard' }]);
    const g = await addGlossaryTerm(root, { term: 'SQL', spoken: 'sequel' });
    expect(g).toEqual([{ term: 'Acme Dashboard' }, { term: 'SQL', spoken: 'sequel' }]);
  });

  it('adding an existing term (any case) updates its spoken form instead of duplicating it', async () => {
    const { root } = await project([{ term: 'SQL', spoken: 'S Q L' }]);
    const g = await addGlossaryTerm(root, { term: 'sql', spoken: 'sequel' });
    expect(g).toEqual([{ term: 'SQL', spoken: 'sequel' }]);
  });

  it('removes a term, ignoring case, and a missing term is not an error', async () => {
    const { root } = await project([{ term: 'SQL', spoken: 'sequel' }, { term: 'Acme' }]);
    expect(await removeGlossaryTerm(root, 'sql')).toEqual([{ term: 'Acme' }]);
    expect(await removeGlossaryTerm(root, 'nothing')).toEqual([{ term: 'Acme' }]);
  });

  it('persists to project.json', async () => {
    const { root, p } = await project();
    await addGlossaryTerm(root, { term: 'Acme' });
    expect((await readJson(p.meta, ProjectMetaSchema)).glossary).toEqual([{ term: 'Acme' }]);
  });

  it('a new term invalidates nothing', async () => {
    const { root, p } = await project();
    await addGlossaryTerm(root, { term: 'Acme' });
    expect(await exists(p.voiceDir)).toBe(true);
    expect(Object.keys((await readJson(p.meta, ProjectMetaSchema)).stages)).toHaveLength(6);
  });

  it('a new term with a spoken form invalidates voice (the usual reason to add one is a mispronunciation just heard)', async () => {
    const { root, p } = await project();
    await addGlossaryTerm(root, { term: 'SQL', spoken: 'sequel' });
    expect(await exists(p.voiceDir)).toBe(false);
    expect(await exists(p.script)).toBe(true);
  });

  it('a changed spoken form invalidates voice and later outputs but keeps the script', async () => {
    const { root, p } = await project([{ term: 'SQL', spoken: 'S Q L' }]);
    await addGlossaryTerm(root, { term: 'SQL', spoken: 'sequel' });
    expect(await exists(p.voiceDir)).toBe(false);
    expect(await exists(p.script)).toBe(true);
  });

  it('removing a term that had a spoken form invalidates voice', async () => {
    const { root, p } = await project([{ term: 'SQL', spoken: 'sequel' }]);
    await removeGlossaryTerm(root, 'SQL');
    expect(await exists(p.voiceDir)).toBe(false);
  });

  it('removing a term without a spoken form invalidates nothing', async () => {
    const { root, p } = await project([{ term: 'Acme' }]);
    await removeGlossaryTerm(root, 'Acme');
    expect(await exists(p.voiceDir)).toBe(true);
  });
});
