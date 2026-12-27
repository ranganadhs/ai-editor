import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DomLine } from '../../../src/project/dom';
import type { RecEvent } from '../../../src/project/types';
import { attachClickNodes, attachNodesOnDisk } from '../../../src/recorder/dom/nodes';

const click = (t: number, extra: Partial<RecEvent> = {}): RecEvent =>
  ({ t, type: 'click', x: 10, y: 10, box: null, selector: 'button', text: 'Go', ...extra }) as RecEvent;
/** rrweb: type 3 = incremental snapshot, source 2 = mouse interaction, data.type 2 = click. */
const rrClick = (s: string, t: number, id: number): DomLine => ({ s, t, e: { type: 3, timestamp: 0, data: { source: 2, type: 2, id } } });
const rrMove = (s: string, t: number): DomLine => ({ s, t, e: { type: 3, timestamp: 0, data: { source: 1, positions: [] } } });

describe('attachClickNodes', () => {
  it('a click gets the node of the nearest rrweb click within tolerance', () => {
    const out = attachClickNodes([click(1000)], [rrClick('a', 1100, 42), rrClick('a', 1190, 43)]);
    expect(out[0]).toMatchObject({ node: { session: 'a', id: 42 } });
  });

  it('a click with no rrweb click nearby has no node', () => {
    const out = attachClickNodes([click(1000)], [rrClick('a', 5000, 42)]);
    expect('node' in out[0]).toBe(false);
  });

  it('each rrweb click is used once', () => {
    const out = attachClickNodes([click(1000), click(1050)], [rrClick('a', 1020, 7)]);
    const nodes = out.map((e) => ('node' in e ? e.node : undefined));
    expect(nodes.filter(Boolean)).toHaveLength(1);
  });

  it('non-click events are unchanged', () => {
    const events: RecEvent[] = [{ t: 5, type: 'move', x: 1, y: 2 }, { t: 6, type: 'scroll', dy: 10 }];
    expect(attachClickNodes(events, [rrClick('a', 5, 1)])).toEqual(events);
  });

  it('other rrweb events are not mistaken for clicks', () => {
    expect('node' in attachClickNodes([click(1000)], [rrMove('a', 1000)])[0]).toBe(false);
  });

  it('matches across two sessions use the session of the matched line', () => {
    const out = attachClickNodes([click(1000), click(9000)], [rrClick('a', 1010, 1), rrClick('b', 9020, 2)]);
    expect(out.map((e) => ('node' in e ? e.node : null))).toEqual([{ session: 'a', id: 1 }, { session: 'b', id: 2 }]);
  });
});

describe('attachNodesOnDisk', () => {
  async function raw(domLines: DomLine[] | null, events: RecEvent[]) {
    const rawDir = await mkdtemp(join(tmpdir(), 'dp-nodes-'));
    await writeFile(join(rawDir, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    if (domLines) {
      await mkdir(join(rawDir, 'dom'));
      await writeFile(join(rawDir, 'dom', 'events.jsonl'), domLines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    }
    return rawDir;
  }
  const read = async (rawDir: string) => (await readFile(join(rawDir, 'events.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

  it('rewrites events.jsonl with node ids and reports how many', async () => {
    const rawDir = await raw([rrClick('a', 1010, 9)], [click(1000), click(7000)]);
    expect(await attachNodesOnDisk(rawDir)).toBe(1);
    const events = await read(rawDir);
    expect(events[0].node).toEqual({ session: 'a', id: 9 });
    expect(events[1].node).toBeUndefined();
  });

  it('leaves the file alone when there is no DOM recording', async () => {
    const rawDir = await raw(null, [click(1000)]);
    const before = await readFile(join(rawDir, 'events.jsonl'), 'utf8');
    expect(await attachNodesOnDisk(rawDir)).toBe(0);
    expect(await readFile(join(rawDir, 'events.jsonl'), 'utf8')).toBe(before);
  });
});
