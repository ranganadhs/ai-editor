import { describe, expect, it } from 'vitest';
import { makeFixture } from '../../scripts/make-fixture';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { glossaryPrompt, parseWhisperJson, parseWhisperProgress, runTranscribe, wordConfidence } from '../../src/stages/transcribe';
import { DEFAULTS } from '../../src/config';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { ProjectMeta } from '../../src/project/types';

const seg = (text: string, from: number, to: number) => ({
  timestamps: { from: '00:00:00.000', to: '00:00:00.000' },
  offsets: { from, to },
  text,
});

describe('parseWhisperJson', () => {
  it('trims text and maps offsets to start/end ms', () => {
    const words = parseWhisperJson({ transcription: [seg(' Hello', 120, 480), seg(' world', 500, 900)] });
    expect(words).toEqual([
      { text: 'Hello', start: 120, end: 480 },
      { text: 'world', start: 500, end: 900 },
    ]);
  });

  it('drops [BLANK_AUDIO] and (music) tokens', () => {
    const words = parseWhisperJson({
      transcription: [seg(' [BLANK_AUDIO]', 0, 100), seg(' Hi', 100, 300), seg(' (music)', 300, 400)],
    });
    expect(words.map((w) => w.text)).toEqual(['Hi']);
  });

  it('merges a punctuation-only token into the previous word', () => {
    const words = parseWhisperJson({ transcription: [seg(' world', 500, 900), seg('.', 900, 950)] });
    expect(words).toEqual([{ text: 'world.', start: 500, end: 950 }]);
  });
});

const tok = (text: string, p: number) => ({ text, p });
const segT = (text: string, from: number, to: number, tokens: { text: string; p: number }[]) => ({ ...seg(text, from, to), tokens });

describe('wordConfidence', () => {
  it('uses the lowest probability among letter/digit tokens', () => {
    expect(wordConfidence([tok(' cus', 0.9), tok('tomer', 0.41)])).toBe(0.41);
  });
  it('ignores punctuation tokens even when their probability is low', () => {
    expect(wordConfidence([tok(' So', 0.8), tok(',', 0.53)])).toBe(0.8);
  });
  it('ignores [_ special tokens', () => {
    expect(wordConfidence([tok('[_BEG_]', 0.99), tok(' hi', 0.7)])).toBe(0.7);
  });
  it('counts digits', () => {
    expect(wordConfidence([tok(' 2024', 0.6)])).toBe(0.6);
  });
  it('returns undefined when no token has a letter or digit', () => {
    expect(wordConfidence([tok(',', 0.5), tok('[_BEG_]', 0.9)])).toBeUndefined();
    expect(wordConfidence([])).toBeUndefined();
  });
});

describe('parseWhisperJson confidence', () => {
  it('attaches confidence to each word', () => {
    const words = parseWhisperJson({
      transcription: [segT(' So,', 110, 320, [tok(' So', 0.8), tok(',', 0.53)]), segT(' um,', 320, 830, [tok(' um', 0.51), tok(',', 0.82)])],
    });
    expect(words).toEqual([
      { text: 'So,', start: 110, end: 320, confidence: 0.8 },
      { text: 'um,', start: 320, end: 830, confidence: 0.51 },
    ]);
  });

  it('a punctuation-only segment merged into the previous word does not change its confidence', () => {
    const words = parseWhisperJson({
      transcription: [segT(' world', 500, 900, [tok(' world', 0.77)]), segT('.', 900, 950, [tok('.', 0.1)])],
    });
    expect(words).toEqual([{ text: 'world.', start: 500, end: 950, confidence: 0.77 }]);
  });

  it('the empty [_BEG_] segment is dropped', () => {
    const words = parseWhisperJson({ transcription: [segT('', 0, 110, [tok('[_BEG_]', 0.99)]), segT(' hi', 110, 300, [tok(' hi', 0.9)])] });
    expect(words.map((w) => w.text)).toEqual(['hi']);
  });

  it('a segment without a tokens array gets no confidence (old whisper output still parses)', () => {
    const [w] = parseWhisperJson({ transcription: [seg(' Hello', 0, 400)] });
    expect(w).toEqual({ text: 'Hello', start: 0, end: 400 });
    expect('confidence' in w).toBe(false);
  });
});

describe('parseWhisperProgress', () => {
  it.each([
    ['whisper_print_progress_callback: progress =  45%', 0.45],
    ['whisper_print_progress_callback: progress = 100%', 1],
    ['whisper_print_progress_callback: progress =   5%', 0.05],
    ['whisper_init_state: kv self size = 1 MB', null],
    ['', null],
  ])('%s -> %s', (line, expected) => {
    expect(parseWhisperProgress(line)).toBe(expected);
  });
});

describe('glossaryPrompt', () => {
  it('joins terms with commas and ends with a period', () => {
    expect(glossaryPrompt([{ term: 'Acme Dashboard' }, { term: 'Gradebook', spoken: 'Grade book' }])).toBe(
      'Acme Dashboard, Gradebook.',
    );
  });
  it('is empty for an empty glossary', () => {
    expect(glossaryPrompt([])).toBe('');
  });
});

describe('runTranscribe', () => {
  async function setup() {
    const root = await mkdtemp(join(tmpdir(), 'dp-transcribe-'));
    const p = projectPaths(root);
    const meta: ProjectMeta = {
      version: 1,
      viewport: { width: 1280, height: 720, dpr: 1 },
      fps: 30,
      srcDurationMs: 5000,
      glossary: [{ term: 'Acme Dashboard' }],
      stages: {},
    };
    await writeJson(p.meta, meta);
    const model = join(root, 'model.bin');
    await writeFile(model, 'x');
    return { root, p, cfg: { ...DEFAULTS, whisperModel: model } };
  }

  it('throws a message naming whisper-cli and the fix when it is missing (exit 127)', async () => {
    const { root, cfg } = await setup();
    const run = async (cmd: string) => ({ stdout: '', stderr: '', code: cmd === 'whisper-cli' ? 127 : 0 });
    await expect(runTranscribe(root, run, cfg)).rejects.toThrow(/whisper-cli.*brew install whisper-cpp/s);
  });

  it('throws naming the model path and fetch command when the model file is missing', async () => {
    const { root, cfg } = await setup();
    const run = async () => ({ stdout: '', stderr: '', code: 0 });
    await expect(runTranscribe(root, run, { ...cfg, whisperModel: '/nope/model.bin' })).rejects.toThrow(
      /\/nope\/model\.bin.*fetch-models\.sh whisper/s,
    );
  });

  it('passes the documented flags and writes work/transcript.json', async () => {
    const { root, p, cfg } = await setup();
    const calls: { cmd: string; args: string[] }[] = [];
    const run = async (cmd: string, args: string[]) => {
      calls.push({ cmd, args });
      if (cmd === 'whisper-cli') {
        const out = args[args.indexOf('-of') + 1];
        await writeFile(`${out}.json`, JSON.stringify({ transcription: [seg(' Hello', 0, 400)] }));
      }
      return { stdout: '', stderr: '', code: 0 };
    };
    const t = await runTranscribe(root, run, cfg);
    expect(t.words).toEqual([{ text: 'Hello', start: 0, end: 400 }]);
    const w = calls.find((c) => c.cmd === 'whisper-cli')!.args;
    expect(w).toEqual(expect.arrayContaining(['-l', 'en', '-ml', '1', '-sow', '-ojf', '-pp']));
    expect(w[w.indexOf('--prompt') + 1]).toBe('Acme Dashboard.');
    expect(JSON.parse(await readFile(p.transcript, 'utf8'))).toEqual(t);
  });
});

describe.skipIf(!process.env.RUN_INTEGRATION)('runTranscribe (integration, real whisper-cli)', () => {
  it('transcribes the fixture speech into ordered words', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-transcribe-int-'));
    await makeFixture(root);
    const t = await runTranscribe(root);
    expect(t.words.length).toBeGreaterThan(10);
    t.words.slice(1).forEach((w, i) => expect(w.start).toBeGreaterThanOrEqual(t.words[i].start));
    expect(t.words.map((w) => w.text.toLowerCase()).join(' ')).toContain('student');
    expect(t.words.every((w) => w.confidence !== undefined && w.confidence > 0 && w.confidence <= 1)).toBe(true);
  }, 180_000);

  it('real whisper reports progress values between 0 and 1 (integration)', async () => {
    if (!process.env.RUN_INTEGRATION) return;
    const root = await mkdtemp(join(tmpdir(), 'dp-transcribe-prog-'));
    await makeFixture(root);
    const seen: number[] = [];
    await runTranscribe(root, undefined, undefined, (f) => {
      if (f !== null) seen.push(f);
    });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((f) => f >= 0 && f <= 1)).toBe(true);
    expect(seen.at(-1)).toBe(1);
  }, 180_000);
});
