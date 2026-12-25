import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RecordingClock } from '../../src/recorder/clock';
import { EventLogWriter, type RawPageEvent } from '../../src/recorder/eventLog';
import { readEvents } from '../../src/project/store';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const START = 1_000_000;

async function setup(flushMs = 5_000) {
  const dir = await mkdtemp(join(tmpdir(), 'dp-evlog-'));
  const path = join(dir, 'raw', 'events.jsonl');
  const clock = new RecordingClock();
  clock.start(START);
  return { path, writer: new EventLogWriter(path, clock, flushMs) };
}
const click = (epochMs: number): RawPageEvent => ({
  epochMs,
  type: 'click',
  x: 10,
  y: 20,
  box: { x: 1, y: 2, w: 3, h: 4 },
  selector: 'button#go',
  text: 'Go',
});

describe('EventLogWriter', () => {
  it('writes JSONL that readEvents accepts, sorted by t', async () => {
    const { path, writer } = await setup();
    writer.add(click(START + 900));
    writer.add({ epochMs: START + 100, type: 'scroll', dy: 30 });
    writer.add({ epochMs: START + 500, type: 'navigate', url: '/b' });
    await writer.close();
    const events = await readEvents(path);
    expect(events.map((e) => e.t)).toEqual([100, 500, 900]);
    expect(events[2]).toMatchObject({ type: 'click', selector: 'button#go', box: { w: 3 } });
  });

  it('drops events that happened before the clock started', async () => {
    const { path, writer } = await setup();
    writer.add({ epochMs: START - 5, type: 'scroll', dy: 1 });
    writer.add({ epochMs: START, type: 'scroll', dy: 2 });
    await writer.close();
    expect((await readEvents(path)).map((e) => e.t)).toEqual([0]);
    expect(writer.count).toBe(1);
  });

  it('flushes on the interval without close, so an abrupt end keeps earlier events', async () => {
    const { path, writer } = await setup(20);
    writer.add(click(START + 50));
    await sleep(150);
    expect((await readFile(path, 'utf8')).trim().split('\n')).toHaveLength(1);
    await writer.close();
  });

  it('close flushes the tail and a second close is harmless', async () => {
    const { path, writer } = await setup();
    writer.add(click(START + 10));
    await writer.close();
    await writer.close();
    expect(await readEvents(path)).toHaveLength(1);
  });

  it('close with no events still leaves a readable empty file', async () => {
    const { path, writer } = await setup();
    await writer.close();
    expect(await readEvents(path)).toEqual([]);
  });
});
