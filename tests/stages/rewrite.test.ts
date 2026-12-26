import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  approveScript,
  eventContext,
  ollamaChat,
  parseUtterances,
  releaseOllamaModel,
  rewriteScript,
  runRewrite,
  type ChatFn,
  type Utterance,
} from '../../src/stages/rewrite';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ScriptSchema, type ProjectMeta, type RecEvent, type Word } from '../../src/project/types';

const w = (text: string, start: number, end: number): Word => ({ text, start, end });
const click = (t: number, text: string | null, selector: string | null = null): RecEvent => ({
  t,
  type: 'click',
  x: 0,
  y: 0,
  box: null,
  selector,
  text,
});

const utterances: Utterance[] = [
  { id: 0, srcStart: 1000, srcEnd: 5000, text: 'so um today I will show how to add a student' },
  { id: 1, srcStart: 6000, srcEnd: 8000, text: 'then we we click save' },
];
const events = [click(7000, 'Save', 'button#save')];
const good = JSON.stringify({
  beats: [
    { id: 0, text: 'Today I will show how to add a student.' },
    { id: 1, text: 'Then we click Save.' },
  ],
});

function scripted(...replies: string[]) {
  const calls: { system: string; user: string; schema: object }[] = [];
  const chat: ChatFn = async (req) => {
    calls.push(req);
    return replies[Math.min(calls.length - 1, replies.length - 1)];
  };
  return { chat, calls };
}

describe('parseUtterances', () => {
  it('splits where a pause exceeds 700 ms', () => {
    const u = parseUtterances([w('a', 0, 100), w('b', 200, 300), w('c', 1200, 1300)]);
    expect(u).toEqual([
      { id: 0, srcStart: 0, srcEnd: 300, text: 'a b' },
      { id: 1, srcStart: 1200, srcEnd: 1300, text: 'c' },
    ]);
  });
  it('splits long runs at 30 words', () => {
    const words = Array.from({ length: 35 }, (_, i) => w(`w${i}`, i * 100, i * 100 + 50));
    const u = parseUtterances(words);
    expect(u.map((x) => x.text.split(' ').length)).toEqual([30, 5]);
  });
  it('returns nothing for no words', () => {
    expect(parseUtterances([])).toEqual([]);
  });
});

describe('eventContext', () => {
  it('describes clicks and navigations near the utterance', () => {
    const ctx = eventContext(utterances[1], [
      click(7000, 'Save'),
      { t: 8300, type: 'navigate', url: '/students' },
      click(20_000, 'Far away'),
    ]);
    expect(ctx).toEqual(['clicked "Save"', 'navigated to /students']);
  });
});

describe('rewriteScript', () => {
  const base = { utterances, events, glossary: [] };

  it('maps llm output to beats with source spans from the utterances', async () => {
    const { chat } = scripted(good);
    const s = await rewriteScript({ ...base, chat });
    expect(s.status).toBe('draft');
    expect(s.beats[0]).toEqual({
      id: 0,
      text: 'Today I will show how to add a student.',
      srcStart: 1000,
      srcEnd: 5000,
      source: 'llm',
      flags: [],
      raw: 'so um today I will show how to add a student',
    });
    expect(s.beats[1].flags).toEqual([]);
  });

  it('drops a beat with empty text', async () => {
    const { chat } = scripted(JSON.stringify({ beats: [{ id: 0, text: 'Hello.' }, { id: 1, text: '' }] }));
    const s = await rewriteScript({ ...base, chat });
    expect(s.beats.map((b) => b.id)).toEqual([0]);
  });

  it('falls back to a lightly cleaned transcript after invalid JSON twice', async () => {
    const { chat, calls } = scripted('not json', 'still not json');
    const s = await rewriteScript({ ...base, chat });
    expect(calls).toHaveLength(2);
    expect(s.beats.every((b) => b.source === 'fallback')).toBe(true);
    expect(s.beats[1].text).toBe('Then we click save.');
  });

  it('falls back when the ids do not match the utterances', async () => {
    const { chat } = scripted(JSON.stringify({ beats: [{ id: 5, text: 'x' }] }));
    const s = await rewriteScript({ ...base, chat });
    expect(s.beats.every((b) => b.source === 'fallback')).toBe(true);
  });

  it('succeeds on the second try and reports source llm', async () => {
    const { chat, calls } = scripted('oops', good);
    const s = await rewriteScript({ ...base, chat });
    expect(calls).toHaveLength(2);
    expect(s.beats.every((b) => b.source === 'llm')).toBe(true);
  });

  it('flags an unsupported term but keeps the beat', async () => {
    const { chat } = scripted(
      JSON.stringify({ beats: [{ id: 0, text: 'Hello.' }, { id: 1, text: 'Then we click Payroll.' }] }),
    );
    const s = await rewriteScript({ ...base, chat });
    expect(s.beats[1]).toMatchObject({ source: 'llm', flags: ['unsupported: Payroll'] });
  });

  it('does not flag a term that was said in a different utterance', async () => {
    const { chat } = scripted(
      JSON.stringify({ beats: [{ id: 0, text: 'Today I will show how to add a student and click Save.' }, { id: 1, text: 'Done.' }] }),
    );
    const s = await rewriteScript({ utterances, events: [], glossary: [], chat });
    expect(s.beats[0].flags).toEqual([]);
  });

  it('includes the clicked button text from the event context in the user prompt', async () => {
    const { chat, calls } = scripted(good);
    await rewriteScript({ ...base, chat });
    expect(calls[0].user).toContain('clicked \\"Save\\"');
  });

  it('does not call the model when there are no utterances', async () => {
    const { chat, calls } = scripted(good);
    const s = await rewriteScript({ utterances: [], events: [], glossary: [], chat });
    expect(s.beats).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('propagates a model error instead of silently falling back', async () => {
    const chat: ChatFn = async () => {
      throw new Error('boom');
    };
    await expect(rewriteScript({ ...base, chat })).rejects.toThrow('boom');
  });
});

describe('ollamaChat', () => {
  it('names "ollama serve" and "ollama pull <model>" when the client fails', async () => {
    const chat = ollamaChat('qwen2.5:7b-instruct', 'http://127.0.0.1:11434', {
      chat: async () => {
        throw new Error('fetch failed');
      },
    });
    await expect(chat({ system: 's', user: 'u', schema: {} })).rejects.toThrow(
      /ollama serve.*ollama pull qwen2\.5:7b-instruct/s,
    );
  });

  it('sends the schema as format with temperature 0 and returns the message content', async () => {
    let seen: any;
    const chat = ollamaChat('m', 'h', {
      chat: async (req: any) => {
        seen = req;
        return { message: { content: '{"beats":[]}' } };
      },
    });
    const out = await chat({ system: 'sys', user: 'usr', schema: { type: 'object' } });
    expect(out).toBe('{"beats":[]}');
    expect(seen).toMatchObject({ model: 'm', format: { type: 'object' }, stream: false, options: { temperature: 0 } });
    expect(seen.messages).toEqual([
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'usr' },
    ]);
  });
});

describe('releaseOllamaModel', () => {
  it('unloads the model by sending keep_alive 0', async () => {
    let seen: any;
    await releaseOllamaModel('qwen2.5:7b-instruct', 'http://h', {
      chat: async () => ({ message: { content: '' } }),
      generate: async (req: any) => {
        seen = req;
        return {};
      },
    });
    expect(seen).toMatchObject({ model: 'qwen2.5:7b-instruct', keep_alive: 0 });
  });

  it('is best effort: a server that is not running is not an error', async () => {
    await expect(
      releaseOllamaModel('m', 'http://h', {
        chat: async () => ({ message: { content: '' } }),
        generate: async () => {
          throw new Error('ECONNREFUSED');
        },
      }),
    ).resolves.toBeUndefined();
  });
});

describe('runRewrite / approveScript', () => {
  it('writes a draft script and approveScript flips it to approved', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-rewrite-'));
    const p = projectPaths(root);
    const meta: ProjectMeta = {
      version: 1,
      viewport: { width: 1280, height: 720, dpr: 1 },
      fps: 30,
      srcDurationMs: 9000,
      glossary: [],
      stages: {},
    };
    await writeJson(p.meta, meta);
    await writeJson(p.transcript, { words: [w('hello', 1000, 1400), w('there', 1500, 1900)] });
    await mkdir(join(root, 'raw'), { recursive: true });
    await writeFile(p.events, '');
    const { chat } = scripted(JSON.stringify({ beats: [{ id: 0, text: 'Hello there.' }] }));
    const draft = await runRewrite(root, chat, async () => {});
    expect(draft.status).toBe('draft');
    expect((await readJson(p.script, ScriptSchema)).status).toBe('draft');
    await approveScript(root);
    expect((await readJson(p.script, ScriptSchema)).status).toBe('approved');
  });
});

describe('runRewrite releases the model', () => {
  async function tmpProject() {
    const root = await mkdtemp(join(tmpdir(), 'dp-release-'));
    const p = projectPaths(root);
    await writeJson(p.meta, {
      version: 1,
      viewport: { width: 1280, height: 720, dpr: 1 },
      fps: 30,
      srcDurationMs: 5000,
      glossary: [],
      stages: {},
    });
    await writeJson(p.transcript, { words: [w('hello', 0, 400)] });
    await mkdir(join(root, 'raw'), { recursive: true });
    await writeFile(p.events, '');
    return root;
  }

  it('calls release once after a successful rewrite', async () => {
    const root = await tmpProject();
    let released = 0;
    const { chat } = scripted(JSON.stringify({ beats: [{ id: 0, text: 'Hello.' }] }));
    await runRewrite(root, chat, async () => void released++);
    expect(released).toBe(1);
  });

  it('calls release even when the model call fails', async () => {
    const root = await tmpProject();
    let released = 0;
    const chat: ChatFn = async () => {
      throw new Error('boom');
    };
    await expect(runRewrite(root, chat, async () => void released++)).rejects.toThrow('boom');
    expect(released).toBe(1);
  });
});

describe('rewriteScript with many utterances and risky output', () => {
  const many = (n: number): Utterance[] =>
    Array.from({ length: n }, (_, i) => ({ id: i, srcStart: i * 1000, srcEnd: i * 1000 + 800, text: `word${i} here` }));
  const idsOf = (user: string): number[] => (JSON.parse(user.split('\n')[0]).utterances as { id: number }[]).map((u) => u.id);
  const answerFor = (user: string) =>
    JSON.stringify({ beats: idsOf(user).map((id) => ({ id, text: `Line ${id}.` })) });

  it('sends at most 12 utterances per call and keeps every beat in order', async () => {
    const sizes: number[] = [];
    const chat: ChatFn = async ({ user }) => {
      sizes.push(idsOf(user).length);
      return answerFor(user);
    };
    const s = await rewriteScript({ utterances: many(30), events: [], glossary: [], chat });
    expect(sizes).toEqual([12, 12, 6]);
    expect(s.beats.map((b) => b.id)).toEqual(Array.from({ length: 30 }, (_, i) => i));
    expect(s.beats.every((b) => b.source === 'llm')).toBe(true);
  });

  it('falls back only for the chunk that failed', async () => {
    const chat: ChatFn = async ({ user }) => (idsOf(user).includes(0) ? 'bad' : answerFor(user));
    const s = await rewriteScript({ utterances: many(30), events: [], glossary: [], chat });
    expect(s.beats.filter((b) => b.source === 'fallback').map((b) => b.id)).toEqual(
      Array.from({ length: 12 }, (_, i) => i),
    );
    expect(s.beats.filter((b) => b.source === 'llm')).toHaveLength(18);
  });

  it('keeps the original wording on every beat so a reviewer can compare', async () => {
    const { chat } = scripted(good);
    const s = await rewriteScript({ utterances, events, glossary: [], chat });
    expect(s.beats.map((b) => b.raw)).toEqual(utterances.map((u) => u.text));
  });

  it('warns when the model drops an utterance that had real content', async () => {
    const dropped: Utterance[] = [
      { id: 0, srcStart: 0, srcEnd: 3000, text: 'now delete the old invoice from the list' },
      { id: 1, srcStart: 4000, srcEnd: 5000, text: 'um uh' },
    ];
    const { chat } = scripted(JSON.stringify({ beats: [{ id: 0, text: '' }, { id: 1, text: '' }] }));
    const s = await rewriteScript({ utterances: dropped, events: [], glossary: [], chat });
    expect(s.beats).toEqual([]);
    expect(s.warnings).toHaveLength(1);
    expect(s.warnings![0]).toMatch(/dropped.*delete the old invoice/i);
  });

  it('stores the dropped utterance next to the warning so it can be restored', async () => {
    const dropped: Utterance[] = [
      { id: 0, srcStart: 100, srcEnd: 3000, text: 'now delete the old invoice from the list' },
      { id: 1, srcStart: 4000, srcEnd: 5000, text: 'um uh' },
    ];
    const { chat } = scripted(JSON.stringify({ beats: [{ id: 0, text: '' }, { id: 1, text: '' }] }));
    const s = await rewriteScript({ utterances: dropped, events: [], glossary: [], chat });
    expect(s.dropped).toEqual([{ id: 0, raw: 'now delete the old invoice from the list', srcStart: 100, srcEnd: 3000 }]);
    expect(s.warnings).toHaveLength(1);
  });

  it('has no dropped list for a clean rewrite', async () => {
    const { chat } = scripted(good);
    const s = await rewriteScript({ utterances, events, glossary: [], chat });
    expect(s.dropped).toBeUndefined();
  });

  it('warns when negations disappear from the cleaned text', async () => {
    const risky: Utterance[] = [{ id: 0, srcStart: 0, srcEnd: 3000, text: 'you cannot undo this' }];
    const { chat } = scripted(JSON.stringify({ beats: [{ id: 0, text: 'You can undo this at any time.' }] }));
    const s = await rewriteScript({ utterances: risky, events: [], glossary: [], chat });
    expect(s.warnings?.some((w) => /negation/i.test(w))).toBe(true);
  });

  it('has no warnings for a clean rewrite', async () => {
    const { chat } = scripted(good);
    const s = await rewriteScript({ utterances, events, glossary: [], chat });
    expect(s.warnings ?? []).toEqual([]);
  });
});

describe('ollamaChat options', () => {
  it('sets an explicit context size so long prompts are not silently truncated', async () => {
    let seen: any;
    const chat = ollamaChat('m', 'h', {
      chat: async (req: any) => {
        seen = req;
        return { message: { content: '{}' } };
      },
    });
    await chat({ system: 's', user: 'u', schema: {} });
    expect(seen.options).toEqual({ temperature: 0, num_ctx: 8192 });
  });
});

describe('runRewrite and cancelling', () => {
  it('a cancel during the model call stops before a script is written, and still releases the model', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-rw-cancel-'));
    const p = projectPaths(root);
    await writeJson(p.meta, { version: 1, viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 5000, glossary: [], stages: {} });
    await writeJson(p.transcript, { words: [w('hello', 0, 400)] });
    await mkdir(join(root, 'raw'), { recursive: true });
    await writeFile(p.events, '');
    const ac = new AbortController();
    const chat: ChatFn = async () => {
      ac.abort(); // the user pressed Cancel while the model was thinking
      return JSON.stringify({ beats: [{ id: 0, text: 'Hello.' }] });
    };
    let released = false;
    await expect(runRewrite(root, chat, async () => void (released = true), undefined, ac.signal)).rejects.toThrow('cancelled');
    expect(released).toBe(true);
    await expect(readJson(p.script, ScriptSchema)).rejects.toThrow();
  });
});
