import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getScriptReview, getTranscriptReview } from '../../src/review/readModels';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta, Script, Transcript } from '../../src/project/types';

const meta: ProjectMeta = {
  version: 1,
  viewport: { width: 1280, height: 720, dpr: 1 },
  fps: 30,
  srcDurationMs: 8000,
  glossary: [{ term: 'Acme Dashboard' }],
  stages: {},
};
const transcript: Transcript = {
  words: [
    { text: 'add', start: 0, end: 300, confidence: 0.9 },
    { text: 'a', start: 320, end: 400, confidence: 0.9 },
    { text: 'costumer.', start: 420, end: 900, confidence: 0.38 },
    { text: 'um,', start: 920, end: 1100, confidence: 0.1 },
    { text: 'then', start: 1120, end: 1400, confidence: 0.9 },
    { text: 'safe', start: 1420, end: 1800, confidence: 0.5 },
    { text: 'Costumer', start: 1820, end: 2300, confidence: 0.45 },
    { text: 'fixed', start: 2320, end: 2600, confidence: 0.1, edited: true },
  ],
};
const script: Script = {
  status: 'draft',
  beats: [
    { id: 0, text: 'Add a customer.', srcStart: 0, srcEnd: 900, source: 'llm', flags: [], raw: 'add a costumer' },
    { id: 1, text: 'Then click Pro.', srcStart: 1120, srcEnd: 1800, source: 'llm', flags: ['unsupported: Pro'], raw: 'then safe' },
  ],
  warnings: ['dropped utterance 2: "Delete the old record."'],
  dropped: [{ id: 2, raw: 'delete the old record', srcStart: 4000, srcEnd: 5000 }],
};

async function project(opts: { withTranscript?: boolean; withScript?: boolean } = { withTranscript: true, withScript: true }) {
  const root = await mkdtemp(join(tmpdir(), 'dp-readmodel-'));
  const p = projectPaths(root);
  await writeJson(p.meta, meta);
  await mkdir(join(root, 'raw'), { recursive: true });
  await writeFile(p.events, JSON.stringify({ t: 500, type: 'click', x: 1, y: 1, box: null, selector: null, text: 'Add customer' }) + '\n' + JSON.stringify({ t: 1500, type: 'click', x: 1, y: 1, box: null, selector: null, text: 'Save' }) + '\n');
  if (opts.withTranscript) await writeJson(p.transcript, transcript);
  if (opts.withScript) await writeJson(p.script, script);
  return { root, p };
}

describe('getTranscriptReview', () => {
  it('lists lines, unsure groups sorted by lowest confidence, and suggestions from the recording', async () => {
    const { root } = await project();
    const r = await getTranscriptReview(root);
    expect(r.threshold).toBe(0.55);
    expect(r.glossary).toEqual([{ term: 'Acme Dashboard' }]);
    expect(r.lines.flatMap((l) => l.words).length).toBe(8);
    expect(r.groups.map((g) => g.key)).toEqual(['costumer', 'safe']);
    expect(r.groups[0].suggestions[0]).toEqual({ text: 'customer', source: 'screen' });
    expect(r.groups[1].suggestions[0]).toEqual({ text: 'save', source: 'screen' });
  });

  it('unsureCount counts words, not groups', async () => {
    const { root } = await project();
    expect((await getTranscriptReview(root)).unsureCount).toBe(3); // costumer. + Costumer + safe
  });

  it('filler words and edited words are not in the groups', async () => {
    const { root } = await project();
    const keys = (await getTranscriptReview(root)).groups.map((g) => g.key);
    expect(keys).not.toContain('um');
    expect(keys).not.toContain('fixed');
  });

  it('a missing transcript gives a clear error naming the file', async () => {
    const { root } = await project({ withScript: true });
    await expect(getTranscriptReview(root)).rejects.toThrow(/transcript\.json.*transcribe/s);
  });

  it('works when the recording has no event log', async () => {
    const { root, p } = await project();
    await writeFile(p.events, '');
    const r = await getTranscriptReview(root);
    expect(r.groups[0].suggestions).toEqual([]);
  });
});

describe('getScriptReview', () => {
  it('carries the raw wording, flags, dropped lines, warnings and a summary', async () => {
    const { root } = await project();
    const r = await getScriptReview(root);
    expect(r.status).toBe('draft');
    expect(r.beats.map((b) => [b.id, b.raw, b.flags])).toEqual([[0, 'add a costumer', []], [1, 'then safe', ['unsupported: Pro']]]);
    expect(r.dropped).toEqual([{ id: 2, raw: 'delete the old record', srcStart: 4000, srcEnd: 5000 }]);
    expect(r.warnings).toEqual(['dropped utterance 2: "Delete the old record."']);
    expect(r.summary).toEqual({ lines: 2, seconds: 2 }); // 6 words / 2.5 per second = 2.4 -> 2
  });

  it('a script with no dropped list or warnings gives empty arrays', async () => {
    const { root, p } = await project();
    await writeJson(p.script, { status: 'approved', beats: [] });
    const r = await getScriptReview(root);
    expect(r).toMatchObject({ status: 'approved', beats: [], dropped: [], warnings: [], summary: { lines: 0, seconds: 0 } });
  });

  it('a beat from an older script without raw gets an empty raw', async () => {
    const { root, p } = await project();
    await writeJson(p.script, { status: 'draft', beats: [{ id: 0, text: 'Hi there.', srcStart: 0, srcEnd: 1, source: 'llm', flags: [] }] });
    expect((await getScriptReview(root)).beats[0].raw).toBe('');
  });

  it('a missing script gives a clear error naming the file', async () => {
    const { root } = await project({ withTranscript: true });
    await expect(getScriptReview(root)).rejects.toThrow(/script\.json.*rewrite/s);
  });
});
