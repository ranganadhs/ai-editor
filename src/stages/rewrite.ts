import { Ollama } from 'ollama';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { DEFAULTS } from '../config';
import { basicClean, findUnsupportedTerms, negationCount } from '../core/guard';
import { projectPaths } from '../project/paths';
import { readEvents, readJson, writeJson } from '../project/store';
import {
  ProjectMetaSchema,
  ScriptSchema,
  TranscriptSchema,
  type GlossaryEntry,
  type RecEvent,
  type Script,
  type Word,
} from '../project/types';

export interface Utterance {
  id: number;
  srcStart: number;
  srcEnd: number;
  text: string;
}

export type ChatFn = (req: { system: string; user: string; schema: object }) => Promise<string>;

/** Groups word indexes into lines: a pause longer than `pauseMs`, or `maxWords` words, starts a new line. */
export function groupWordIndexes(words: Word[], pauseMs = 700, maxWords = 30): number[][] {
  const groups: number[][] = [];
  let current: number[] = [];
  words.forEach((w, i) => {
    const last = current.length ? words[current[current.length - 1]] : null;
    if (last && (w.start - last.end > pauseMs || current.length >= maxWords)) {
      groups.push(current);
      current = [];
    }
    current.push(i);
  });
  if (current.length) groups.push(current);
  return groups;
}

export function parseUtterances(words: Word[], pauseMs = 700, maxWords = 30): Utterance[] {
  return groupWordIndexes(words, pauseMs, maxWords).map((idx, id) => ({
    id,
    srcStart: words[idx[0]].start,
    srcEnd: words[idx[idx.length - 1]].end,
    text: idx.map((i) => words[i].text).join(' '),
  }));
}

export function eventContext(u: Utterance, events: RecEvent[]): string[] {
  const lo = u.srcStart - 500;
  const hi = u.srcEnd + 500;
  const out: string[] = [];
  for (const e of events) {
    if (e.t < lo || e.t > hi) continue;
    if (e.type === 'click') {
      if (e.text) out.push(`clicked "${e.text}"`);
      else if (e.selector) out.push(`clicked ${e.selector}`);
    } else if (e.type === 'navigate') out.push(`navigated to ${e.url}`);
    else if (e.type === 'type-start' && e.selector) out.push(`typed into ${e.selector}`);
  }
  return out;
}

const BeatsResponseSchema = z.object({ beats: z.array(z.object({ id: z.number().int(), text: z.string() })) });
const RESPONSE_SCHEMA = zodToJsonSchema(BeatsResponseSchema) as object;

const SYSTEM_PROMPT = [
  'You turn rough spoken narration of a software demo into clean narration for a voice-over.',
  'Rules:',
  '- Keep the meaning and the order. Remove filler words, false starts and repetition. Fix grammar. Write natural spoken English.',
  '- Use the "screen" notes (what was clicked or opened) to make vague phrases like "this button" precise.',
  '- Never add features, names, numbers or claims that are not in the speech, the screen notes or the glossary.',
  '- Return one entry per utterance with the same id. Keep each utterance\'s content in its own entry: never move or merge content between entries. Use an empty string if an utterance has no real content.',
  '- Reply with JSON only, matching the schema.',
].join('\n');

function parseLlm(raw: string, utterances: Utterance[]): Map<number, string> | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = BeatsResponseSchema.safeParse(json);
  if (!parsed.success) return null;
  const ids = parsed.data.beats.map((b) => b.id);
  const expected = utterances.map((u) => u.id);
  if (ids.length !== expected.length || new Set(ids).size !== ids.length || !expected.every((id) => ids.includes(id))) {
    return null;
  }
  return new Map(parsed.data.beats.map((b) => [b.id, b.text.trim()]));
}

/** Everything said or clicked in the recording: terms in a narration line must be supported by one of these. */
export function supportTexts(utterances: Utterance[], events: RecEvent[], glossary: GlossaryEntry[]): string[] {
  return [
    ...utterances.map((u) => u.text),
    ...utterances.flatMap((u) => eventContext(u, events)),
    ...glossary.flatMap((g) => [g.term, g.spoken ?? '']),
  ];
}

export const CHUNK_SIZE = 12;

export async function rewriteScript(args: {
  utterances: Utterance[];
  events: RecEvent[];
  glossary: GlossaryEntry[];
  chat: ChatFn;
  chunkSize?: number;
  onChunk?: (done: number, total: number) => void;
}): Promise<Script> {
  const { utterances, events, glossary, chat } = args;
  const chunkSize = args.chunkSize ?? CHUNK_SIZE;
  if (utterances.length === 0) return { status: 'draft', beats: [] };

  const contexts = new Map(utterances.map((u) => [u.id, eventContext(u, events)]));
  const llmText = new Map<number, string>();
  const fallbackIds = new Set<number>();

  // Long recordings go to the model in small chunks; a bad reply only costs its own chunk.
  for (let i = 0; i < utterances.length; i += chunkSize) {
    const slice = utterances.slice(i, i + chunkSize);
    const user = JSON.stringify({
      glossary: glossary.map((g) => g.term),
      utterances: slice.map((u) => ({ id: u.id, speech: u.text, screen: contexts.get(u.id) })),
    });
    let result: Map<number, string> | null = null;
    for (let attempt = 0; attempt < 2 && !result; attempt++) {
      const hint = attempt === 0 ? '' : '\nYour previous reply was not valid. Reply with JSON only, one entry per utterance id.';
      result = parseLlm(await chat({ system: SYSTEM_PROMPT, user: user + hint, schema: RESPONSE_SCHEMA }), slice);
    }
    if (result) result.forEach((text, id) => llmText.set(id, text));
    else slice.forEach((u) => fallbackIds.add(u.id));
    args.onChunk?.(Math.floor(i / chunkSize) + 1, Math.ceil(utterances.length / chunkSize));
  }

  // the model may move words between neighbouring utterances, so check against everything said and clicked
  const support = supportTexts(utterances, events, glossary);
  const beats: Script['beats'] = [];
  const warnings: string[] = [];
  const dropped: NonNullable<Script['dropped']> = [];
  let rawNegations = 0;
  let cleanedNegations = 0;
  for (const u of utterances) {
    const base = { id: u.id, srcStart: u.srcStart, srcEnd: u.srcEnd, raw: u.text };
    if (fallbackIds.has(u.id)) {
      const text = basicClean(u.text);
      if (text) beats.push({ ...base, text, source: 'fallback', flags: [] });
      continue;
    }
    const text = llmText.get(u.id) ?? '';
    rawNegations += negationCount(u.text);
    if (!text) {
      const kept = basicClean(u.text);
      if (kept.split(/\s+/).filter(Boolean).length >= 4) {
        warnings.push(`dropped utterance ${u.id}: "${kept}"`);
        dropped.push({ id: u.id, raw: u.text, srcStart: u.srcStart, srcEnd: u.srcEnd });
      }
      continue;
    }
    cleanedNegations += negationCount(text);
    const unsupported = findUnsupportedTerms(text, support);
    beats.push({ ...base, text, source: 'llm', flags: unsupported.length ? [`unsupported: ${unsupported.join(', ')}`] : [] });
  }
  if (cleanedNegations < rawNegations) {
    warnings.push(
      `possible dropped negation: the speech has ${rawNegations} negation word(s) but the cleaned script has ${cleanedNegations}`,
    );
  }
  return {
    status: 'draft',
    beats,
    ...(warnings.length ? { warnings } : {}),
    ...(dropped.length ? { dropped } : {}),
  };
}

export interface ChatClient {
  chat(req: any): Promise<{ message: { content: string } }>;
  generate?(req: any): Promise<unknown>;
}

/** Unloads the model from memory right away (Ollama keep_alive 0). Best effort. */
export async function releaseOllamaModel(model: string, host: string, client?: ChatClient): Promise<void> {
  try {
    const c = client ?? new Ollama({ host });
    await c.generate?.({ model, prompt: '', keep_alive: 0 });
  } catch {
    // nothing to release if the server is not running
  }
}

export function ollamaChat(model: string, host: string, client?: ChatClient): ChatFn {
  return async ({ system, user, schema }) => {
    const c = client ?? new Ollama({ host });
    try {
      const res = await c.chat({
        model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        format: schema,
        stream: false,
        options: { temperature: 0, num_ctx: 8192 },
      });
      return res.message.content;
    } catch (e) {
      throw new Error(
        `could not get a reply from ollama at ${host} (${(e as Error).message}). ` +
          `Start it with: ollama serve  — and make sure the model is installed: ollama pull ${model}`,
      );
    }
  };
}

export async function runRewrite(
  root: string,
  chat: ChatFn = ollamaChat(DEFAULTS.ollamaModel, DEFAULTS.ollamaHost),
  release: () => Promise<void> = () => releaseOllamaModel(DEFAULTS.ollamaModel, DEFAULTS.ollamaHost),
  report?: (fraction: number | null, detail?: string) => void,
  signal?: AbortSignal,
): Promise<Script> {
  const p = projectPaths(root);
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const transcript = await readJson(p.transcript, TranscriptSchema);
  const events = await readEvents(p.events);
  try {
    const script = await rewriteScript({
      utterances: parseUtterances(transcript.words),
      events,
      glossary: meta.glossary,
      chat,
      onChunk: (done, total) => {
        if (signal?.aborted) throw new Error('cancelled'); // no half-finished script is ever written
        report?.(done / total, `part ${done} of ${total}`);
      },
    });
    await writeJson(p.script, script);
    return script;
  } finally {
    await release(); // models only live while a job runs
  }
}

export async function approveScript(root: string): Promise<void> {
  const p = projectPaths(root);
  const script = await readJson(p.script, ScriptSchema);
  await writeJson(p.script, { ...script, status: 'approved' });
}
