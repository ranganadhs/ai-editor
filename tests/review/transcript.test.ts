import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseUtterances } from '../../src/stages/rewrite';
import {
  applyWordEdit,
  DEFAULT_UNSURE_THRESHOLD,
  editTranscript,
  fixWord,
  replaceLineText,
  saveTranscript,
  transcriptLines,
  unsureGroups,
} from '../../src/review/transcript';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { runRewrite, type ChatFn } from '../../src/stages/rewrite';
import { STAGE_NAMES, ScriptSchema, type ProjectMeta, type Transcript, type Word } from '../../src/project/types';

const w = (text: string, start: number, end: number, confidence?: number): Word =>
  confidence === undefined ? { text, start, end } : { text, start, end, confidence };

const sample = (): Transcript => ({
  words: [
    w('Today', 0, 300, 0.95),
    w('I', 320, 400, 0.9),
    w('add', 420, 700, 0.9),
    w('a', 720, 800, 0.9),
    w('costumer.', 820, 1400, 0.38),
    // pause > 700 ms starts a new line
    w('um,', 2500, 2800, 0.2),
    w('then', 2820, 3100, 0.9),
    w('Costumer', 3120, 3600, 0.41),
    w('costumer,', 3620, 4000, 0.45),
    w('costume', 4020, 4400, 0.3),
  ],
});

describe('transcriptLines', () => {
  it('groups words exactly like the rewrite stage groups utterances', () => {
    const t = sample();
    const lines = transcriptLines(t);
    const utts = parseUtterances(t.words);
    expect(lines.map((l) => [l.id, l.startMs, l.endMs])).toEqual(utts.map((u) => [u.id, u.srcStart, u.srcEnd]));
    expect(lines.map((l) => l.words.map((x) => x.text).join(' '))).toEqual(utts.map((u) => u.text));
  });

  it('flags unsure words: below the threshold, not a filler, not edited', () => {
    const t = sample();
    t.words.push({ ...w('fixed', 4420, 4800, 0.1), edited: true });
    const flat = transcriptLines(t).flatMap((l) => l.words);
    const byText = (s: string) => flat.find((x) => x.text === s)!;
    expect(byText('costumer.').unsure).toBe(true);
    expect(byText('Today').unsure).toBe(false);
    expect(byText('um,').unsure).toBe(false); // filler
    expect(byText('fixed').unsure).toBe(false); // edited
    expect(DEFAULT_UNSURE_THRESHOLD).toBe(0.55);
  });

  it('a word without confidence is never unsure', () => {
    expect(transcriptLines({ words: [w('hi', 0, 100)] })[0].words[0].unsure).toBe(false);
  });

  it('indexes point back into the transcript', () => {
    const t = sample();
    const flat = transcriptLines(t).flatMap((l) => l.words);
    expect(flat.map((x) => t.words[x.index].text)).toEqual(flat.map((x) => x.text));
  });

  it('an empty transcript has no lines', () => {
    expect(transcriptLines({ words: [] })).toEqual([]);
  });
});

describe('unsureGroups', () => {
  it('merges differently punctuated or capitalized spellings and keeps the lowest confidence', () => {
    const groups = unsureGroups(sample());
    const g = groups.find((x) => x.key === 'costumer')!;
    expect(g.count).toBe(3);
    expect(g.minConfidence).toBe(0.38);
    expect(g.indexes).toEqual([4, 7, 8]);
    expect(g.text.toLowerCase()).toBe('costumer');
  });

  it('is sorted by lowest confidence and leaves out fillers', () => {
    const groups = unsureGroups(sample());
    expect(groups.map((x) => x.key)).toEqual(['costume', 'costumer']);
    expect(groups.some((x) => x.key === 'um')).toBe(false);
  });

  it('respects a custom threshold', () => {
    expect(unsureGroups(sample(), 0.35).map((x) => x.key)).toEqual(['costume']);
  });
});

describe('applyWordEdit', () => {
  it('keeps the old word punctuation and capital', () => {
    const out = applyWordEdit(sample(), 7, 'customer'); // "Costumer"
    expect(out.words[7].text).toBe('Customer');
    const out2 = applyWordEdit(sample(), 4, 'customer'); // "costumer."
    expect(out2.words[4].text).toBe('customer.');
    expect(out2.words[4]).toMatchObject({ edited: true, confidence: 1, start: 820, end: 1400 });
  });

  it('keeps capitals the user types explicitly', () => {
    expect(applyWordEdit(sample(), 4, 'CustomerX').words[4].text).toBe('CustomerX.');
  });

  it('similar:true changes every word with the same normalized text, and only those', () => {
    const out = applyWordEdit(sample(), 4, 'customer', { similar: true });
    expect(out.words.map((x) => x.text)).toEqual(['Today', 'I', 'add', 'a', 'customer.', 'um,', 'then', 'Customer', 'customer,', 'costume']);
    expect(out.words.filter((x) => x.edited)).toHaveLength(3);
  });

  it('an empty replacement deletes the word', () => {
    const out = applyWordEdit(sample(), 5, '');
    expect(out.words).toHaveLength(9);
    expect(out.words.some((x) => x.text === 'um,')).toBe(false);
  });

  it('does not mutate its input', () => {
    const t = sample();
    const copy = JSON.parse(JSON.stringify(t));
    applyWordEdit(t, 4, 'customer', { similar: true });
    expect(t).toEqual(copy);
  });

  it('one word edited into three keeps times inside the old word and non-decreasing (Review Focus 2)', () => {
    const out = applyWordEdit(sample(), 4, 'a custom service');
    const parts = out.words.slice(4, 7);
    expect(parts.map((x) => x.text)).toEqual(['a', 'custom', 'service.']);
    expect(parts[0].start).toBe(820);
    expect(parts[2].end).toBe(1400);
    parts.slice(1).forEach((x, i) => {
      expect(x.start).toBeGreaterThanOrEqual(parts[i].end - 1);
      expect(x.start).toBeLessThan(x.end);
    });
    expect(out.words).toHaveLength(12);
  });

  it('throws a clear error for an index that does not exist', () => {
    expect(() => applyWordEdit(sample(), 99, 'x')).toThrow(/no word at index 99/);
  });
});

describe('replaceLineText', () => {
  it('spreads five new words over a line that had three', () => {
    const t: Transcript = { words: [w('a', 1000, 1300), w('b', 1400, 1700), w('c', 1800, 2100)] };
    const out = replaceLineText(t, 0, 'one two three four five');
    expect(out.words.map((x) => x.text)).toEqual(['one', 'two', 'three', 'four', 'five']);
    expect(out.words[0].start).toBe(1000);
    expect(out.words[4].end).toBe(2100);
    out.words.slice(1).forEach((x, i) => expect(x.start).toBeGreaterThanOrEqual(out.words[i].end - 1));
    expect(out.words.every((x) => x.edited && x.confidence === 1)).toBe(true);
  });

  it('leaves other lines untouched', () => {
    const t = sample();
    const out = replaceLineText(t, 0, 'Today I add a customer');
    const rest = out.words.slice(5);
    expect(rest).toEqual(t.words.slice(5));
  });

  it('emptying the only line leaves no words, and no lines', () => {
    const out = replaceLineText({ words: [w('a', 0, 100)] }, 0, '   ');
    expect(out).toEqual({ words: [] });
    expect(transcriptLines(out)).toEqual([]);
  });

  it('throws for an unknown line', () => {
    expect(() => replaceLineText(sample(), 9, 'x')).toThrow(/no line 9/);
  });
});

describe('saveTranscript', () => {
  it('writes transcript.json and keeps the original once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-tsave-'));
    const p = projectPaths(root);
    const first = sample();
    await saveTranscript(root, first);
    const second = applyWordEdit(first, 4, 'customer');
    await saveTranscript(root, second);
    const third = applyWordEdit(second, 7, 'customer');
    await saveTranscript(root, third);
    const original = JSON.parse(await readFile(join(root, 'work', 'transcript.original.json'), 'utf8'));
    expect(original).toEqual(first);
    expect(JSON.parse(await readFile(p.transcript, 'utf8'))).toEqual(third);
  });
});

describe('editTranscript', () => {
  const exists = (path: string) => access(path).then(() => true, () => false);

  async function project() {
    const root = await mkdtemp(join(tmpdir(), 'dp-edit-'));
    const p = projectPaths(root);
    const meta: ProjectMeta = {
      version: 1,
      viewport: { width: 1280, height: 720, dpr: 1 },
      fps: 30,
      srcDurationMs: 5000,
      glossary: [],
      stages: Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: 'x' }])),
    };
    await writeJson(p.meta, meta);
    await writeJson(p.transcript, sample());
    await writeJson(p.script, { status: 'approved', beats: [] });
    await mkdir(p.voiceDir, { recursive: true });
    await writeFile(join(p.voiceDir, '0.wav'), 'x');
    await writeJson(p.timeMap, { segments: [], totalOutMs: 0 });
    await writeJson(p.zoomPlan, { keyframes: [], crossfades: [] });
    await mkdir(join(root, 'raw'), { recursive: true });
    await writeFile(p.events, '');
    return { root, p };
  }

  it('rewrites the file, keeps the original once, and removes the script and every later output (Review Focus 3)', async () => {
    const { root, p } = await project();
    const out = await editTranscript(root, (t) => applyWordEdit(t, 4, 'customer'));
    expect(out.words[4].text).toBe('customer.');
    expect((await readJson(p.transcript, (await import('../../src/project/types')).TranscriptSchema)).words[4].text).toBe('customer.');
    expect(JSON.parse(await readFile(join(root, 'work', 'transcript.original.json'), 'utf8')).words[4].text).toBe('costumer.');
    for (const gone of [p.script, p.voiceDir, p.timeMap, p.zoomPlan]) expect(await exists(gone)).toBe(false);
    await editTranscript(root, (t) => applyWordEdit(t, 7, 'customer'));
    expect(JSON.parse(await readFile(join(root, 'work', 'transcript.original.json'), 'utf8')).words[4].text).toBe('costumer.');
  });

  it('a function that empties the transcript leaves no words, and the next rewrite writes an empty script instead of crashing (Review Focus 2)', async () => {
    const { root, p } = await project();
    await editTranscript(root, () => ({ words: [] }));
    let called = 0;
    const chat: ChatFn = async () => {
      called++;
      return '{"beats":[]}';
    };
    const script = await runRewrite(root, chat, async () => {});
    expect(script.beats).toEqual([]);
    expect(called).toBe(0);
    expect((await readJson(p.script, ScriptSchema)).beats).toEqual([]);
  });

  it('the rewrite stage reads the edited text', async () => {
    const { root } = await project();
    await editTranscript(root, (t) => applyWordEdit(t, 4, 'customer', { similar: true }));
    let prompt = '';
    const chat: ChatFn = async (req) => {
      prompt += req.user;
      return JSON.stringify({ beats: [{ id: 0, text: 'x' }, { id: 1, text: 'y' }] });
    };
    await runRewrite(root, chat, async () => {});
    expect(prompt).toContain('customer.');
    expect(prompt).not.toContain('costumer');
  });
});

describe('fixWord', () => {
  async function project() {
    const root = await mkdtemp(join(tmpdir(), 'dp-fix-'));
    const p = projectPaths(root);
    const meta: ProjectMeta = {
      version: 1,
      viewport: { width: 1280, height: 720, dpr: 1 },
      fps: 30,
      srcDurationMs: 5000,
      glossary: [],
      stages: Object.fromEntries(STAGE_NAMES.map((s) => [s, { doneAt: 'x' }])),
    };
    await writeJson(p.meta, meta);
    await writeJson(p.transcript, sample());
    await writeJson(p.script, { status: 'approved', beats: [] });
    return { root, p };
  }

  it('changes every similar word and reports how many', async () => {
    const { root, p } = await project();
    expect(await fixWord(root, 'costumer', 'customer')).toBe(3);
    const words = JSON.parse(await readFile(p.transcript, 'utf8')).words.map((x: Word) => x.text);
    expect(words).toEqual(['Today', 'I', 'add', 'a', 'customer.', 'um,', 'then', 'Customer', 'customer,', 'costume']);
  });

  it('matches ignoring case and punctuation', async () => {
    const { root } = await project();
    expect(await fixWord(root, 'COSTUMER.', 'customer')).toBe(3);
  });

  it('with no match returns 0 and touches nothing (no invalidation)', async () => {
    const { root, p } = await project();
    expect(await fixWord(root, 'nothinglikethis', 'x')).toBe(0);
    await expect(access(p.script)).resolves.toBeUndefined();
    await expect(access(join(root, 'work', 'transcript.original.json'))).rejects.toThrow();
  });
});
