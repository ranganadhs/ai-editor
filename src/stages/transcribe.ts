import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { DEFAULTS, FETCH_MODELS, type Config } from '../config';
import { runCommand } from '../lib/exec';
import { projectPaths } from '../project/paths';
import { readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, type GlossaryEntry, type Transcript, type Word } from '../project/types';

interface WhisperSegment {
  offsets: { from: number; to: number };
  text: string;
  tokens?: { text: string; p: number }[];
}

const NON_SPEECH = /^[\[(].*[\])]$/;
const PUNCTUATION_ONLY = /^[^\p{L}\p{N}]+$/u;

/**
 * A word's confidence is the lowest probability among its letter/digit tokens. Punctuation tokens carry their own
 * (often low) scores and special tokens like [_BEG_] are not speech, so neither counts.
 */
export function wordConfidence(tokens: { text: string; p: number }[]): number | undefined {
  const scores = tokens.filter((t) => /[\p{L}\p{N}]/u.test(t.text) && !t.text.trim().startsWith('[_')).map((t) => t.p);
  return scores.length ? Math.min(...scores) : undefined;
}

/** Parses whisper-cli `-ojf` output produced with `-ml 1 -sow` (one word per segment). */
export function parseWhisperJson(json: unknown): Word[] {
  const segments = ((json as { transcription?: WhisperSegment[] }).transcription ?? []) as WhisperSegment[];
  const words: Word[] = [];
  for (const s of segments) {
    const text = s.text.trim();
    if (!text || NON_SPEECH.test(text)) continue;
    const prev = words[words.length - 1];
    if (PUNCTUATION_ONLY.test(text) && prev) {
      prev.text += text;
      prev.end = Math.max(prev.end, s.offsets.to);
      continue;
    }
    const confidence = s.tokens ? wordConfidence(s.tokens) : undefined;
    words.push({ text, start: s.offsets.from, end: s.offsets.to, ...(confidence !== undefined ? { confidence } : {}) });
  }
  return words;
}

export function glossaryPrompt(glossary: GlossaryEntry[]): string {
  return glossary.length ? `${glossary.map((g) => g.term).join(', ')}.` : '';
}

export async function runTranscribe(
  root: string,
  run: typeof runCommand = runCommand,
  cfg: Config = DEFAULTS,
): Promise<Transcript> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  await mkdir(resolve(p.audio16k, '..'), { recursive: true });

  const prep = await run('ffmpeg', ['-y', '-i', p.mic, '-ar', '16000', '-ac', '1', p.audio16k]);
  if (prep.code === 127) throw new Error('ffmpeg not found; install it with: brew install ffmpeg');
  if (prep.code !== 0) throw new Error(`ffmpeg could not prepare ${p.mic}: ${prep.stderr.trim().split('\n').slice(-2).join(' ')}`);

  const model = resolve(cfg.whisperModel);
  const prompt = glossaryPrompt(meta.glossary);
  const args = ['-m', model, '-f', p.audio16k, '-l', 'en', '-ml', '1', '-sow', '-ojf', '-of', p.whisperOut];
  if (prompt) args.push('--prompt', prompt);
  if (!existsSync(model)) {
    throw new Error(`whisper model missing at ${model}; run: bash ${FETCH_MODELS} whisper`);
  }
  const w = await run('whisper-cli', args);
  if (w.code === 127) throw new Error('whisper-cli not found; install it with: brew install whisper-cpp');
  if (w.code !== 0) throw new Error(`whisper-cli failed (${w.code}): ${w.stderr.trim().split('\n').slice(-3).join(' ')}`);

  const words = parseWhisperJson(JSON.parse(await readFile(`${p.whisperOut}.json`, 'utf8')));
  const transcript: Transcript = { words };
  await writeJson(p.transcript, transcript);
  return transcript;
}
