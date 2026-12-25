import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { editBeatText, restoreDropped } from '../../src/review/script';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ProjectMetaSchema, STAGE_NAMES, ScriptSchema, type ProjectMeta, type Script } from '../../src/project/types';

const exists = (path: string) => access(path).then(() => true, () => false);

const script = (): Script => ({
  status: 'approved',
  beats: [
    { id: 0, text: 'Click Save.', srcStart: 0, srcEnd: 900, source: 'llm', flags: ['unsupported: Pro'], raw: 'click on save' },
    { id: 2, text: 'That is it.', srcStart: 6000, srcEnd: 6800, source: 'llm', flags: [], raw: 'that is it' },
  ],
  warnings: ['dropped utterance 1: "Delete the old duplicate record."', 'possible dropped negation: x'],
  dropped: [{ id: 1, raw: 'delete the old duplicate record', srcStart: 3000, srcEnd: 4200 }],
});

async function project() {
  const root = await mkdtemp(join(tmpdir(), 'dp-script-'));
  const p = projectPaths(root);
  const meta: ProjectMeta = {
    version: 1,
    viewport: { width: 1280, height: 720, dpr: 1 },
    fps: 30,
    srcDurationMs: 8000,
    glossary: [],
    stages: Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: 'x' }])),
  };
  await writeJson(p.meta, meta);
  await writeJson(p.transcript, {
    words: [
      { text: 'click', start: 0, end: 300 },
      { text: 'on', start: 320, end: 500 },
      { text: 'save', start: 520, end: 900 },
      { text: 'delete', start: 3000, end: 3300 },
      { text: 'the', start: 3320, end: 3500 },
      { text: 'old', start: 3520, end: 3700 },
      { text: 'duplicate', start: 3720, end: 4000 },
      { text: 'record', start: 4020, end: 4200 },
      { text: 'that', start: 6000, end: 6200 },
      { text: 'is', start: 6220, end: 6400 },
      { text: 'it', start: 6420, end: 6800 },
    ],
  });
  await mkdir(join(root, 'raw'), { recursive: true });
  await writeFile(p.events, JSON.stringify({ t: 500, type: 'click', x: 1, y: 1, box: null, selector: null, text: 'Save' }) + '\n');
  await writeJson(p.script, script());
  await mkdir(p.voiceDir, { recursive: true });
  await writeFile(join(p.voiceDir, '0.wav'), 'x');
  await writeJson(p.timeMap, { segments: [], totalOutMs: 0 });
  await mkdir(p.outDir, { recursive: true });
  await writeFile(p.final, 'x');
  return { root, p };
}

describe('editBeatText', () => {
  it('updates the text, clears flags the new wording no longer triggers, and sets the status back to draft', async () => {
    const { root, p } = await project();
    const out = await editBeatText(root, 0, '  Click the Save button.  ');
    expect(out.beats[0]).toMatchObject({ id: 0, text: 'Click the Save button.', flags: [], source: 'llm', raw: 'click on save' });
    expect(out.status).toBe('draft');
    expect(await readJson(p.script, ScriptSchema)).toEqual(out);
  });

  it('flags a new unsupported term the user typed', async () => {
    const { root } = await project();
    const out = await editBeatText(root, 0, 'Click Payroll.');
    expect(out.beats[0].flags).toEqual(['unsupported: Payroll']);
  });

  it('empty text removes the beat', async () => {
    const { root } = await project();
    const out = await editBeatText(root, 2, '   ');
    expect(out.beats.map((b) => b.id)).toEqual([0]);
  });

  it('invalidates voice and everything after it, but keeps the script', async () => {
    const { root, p } = await project();
    await editBeatText(root, 0, 'Click Save.');
    expect(await exists(p.voiceDir)).toBe(false);
    expect(await exists(p.timeMap)).toBe(false);
    expect(await exists(p.final)).toBe(false);
    expect(await exists(p.script)).toBe(true);
    expect(Object.keys((await readJson(p.meta, ProjectMetaSchema)).stages).sort()).toEqual(['rewrite', 'transcribe']);
  });

  it('an unknown beat id throws a message naming the id', async () => {
    const { root } = await project();
    await expect(editBeatText(root, 99, 'x')).rejects.toThrow(/no beat 99/);
  });
});

describe('restoreDropped', () => {
  it('puts the line back in time order and removes the dropped entry and its warning', async () => {
    const { root, p } = await project();
    const out = await restoreDropped(root, 1);
    expect(out.beats.map((b) => b.id)).toEqual([0, 1, 2]);
    expect(out.beats[1]).toMatchObject({ id: 1, text: 'Delete the old duplicate record.', source: 'fallback', flags: [], srcStart: 3000, srcEnd: 4200, raw: 'delete the old duplicate record' });
    expect(out.dropped).toEqual([]);
    expect(out.warnings).toEqual(['possible dropped negation: x']);
    expect(out.status).toBe('draft');
    expect(await readJson(p.script, ScriptSchema)).toEqual(out);
  });

  it('invalidates voice and later outputs', async () => {
    const { root, p } = await project();
    await restoreDropped(root, 1);
    expect(await exists(p.voiceDir)).toBe(false);
  });

  it('an unknown id throws a message naming it', async () => {
    const { root } = await project();
    await expect(restoreDropped(root, 7)).rejects.toThrow(/no dropped line 7/);
  });
});
