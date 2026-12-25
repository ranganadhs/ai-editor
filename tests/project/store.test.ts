import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readEvents, readJson, writeJson } from '../../src/project/store';
import { TranscriptSchema, type Transcript } from '../../src/project/types';

async function tmp() {
  return mkdtemp(join(tmpdir(), 'dp-store-'));
}

describe('readEvents', () => {
  it('sorts by t', async () => {
    const dir = await tmp();
    const file = join(dir, 'events.jsonl');
    await writeFile(
      file,
      [
        JSON.stringify({ t: 300, type: 'scroll', dy: 10 }),
        JSON.stringify({ t: 100, type: 'move', x: 1, y: 2 }),
        '',
        JSON.stringify({ t: 200, type: 'navigate', url: '/a' }),
      ].join('\n'),
    );
    const events = await readEvents(file);
    expect(events.map((e) => e.t)).toEqual([100, 200, 300]);
  });

  it('rejects an event with unknown type', async () => {
    const dir = await tmp();
    const file = join(dir, 'events.jsonl');
    await writeFile(file, JSON.stringify({ t: 1, type: 'teleport' }));
    await expect(readEvents(file)).rejects.toThrow(/events\.jsonl/);
  });
});

describe('readJson / writeJson', () => {
  it('round-trips a Transcript and creates parent dirs', async () => {
    const dir = await tmp();
    const file = join(dir, 'a', 'b', 'transcript.json');
    const value: Transcript = { words: [{ text: 'hello', start: 0, end: 400 }] };
    await writeJson(file, value);
    expect(await readJson(file, TranscriptSchema)).toEqual(value);
  });

  it('throws a message containing the file path when schema validation fails', async () => {
    const dir = await tmp();
    const file = join(dir, 'bad.json');
    await writeFile(file, JSON.stringify({ words: 'nope' }));
    await expect(readJson(file, TranscriptSchema)).rejects.toThrow(file);
  });
});
