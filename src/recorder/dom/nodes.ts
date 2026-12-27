import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DomLine } from '../../project/dom';
import { RecEventSchema, type RecEvent } from '../../project/types';

interface RrClick {
  s: string;
  t: number;
  id: number;
  used: boolean;
}

/** rrweb event type 3 (incremental), source 2 (mouse interaction), data.type 2 (click). */
function rrClicks(lines: DomLine[]): RrClick[] {
  const out: RrClick[] = [];
  for (const l of lines) {
    const d = l.e.data as { source?: number; type?: number; id?: number } | undefined;
    if (l.e.type === 3 && d?.source === 2 && d.type === 2 && typeof d.id === 'number') out.push({ s: l.s, t: l.t, id: d.id, used: false });
  }
  return out;
}

/**
 * Gives each recorded click the rrweb node it hit. The click preload cannot see rrweb's node map, so the click is
 * matched to rrweb's own click event nearest in time; a click with no match keeps no node.
 */
export function attachClickNodes(events: RecEvent[], lines: DomLine[], toleranceMs = 250): RecEvent[] {
  const candidates = rrClicks(lines);
  return events.map((e) => {
    if (e.type !== 'click') return e;
    let best: RrClick | null = null;
    for (const c of candidates) {
      if (c.used || Math.abs(c.t - e.t) > toleranceMs) continue;
      if (!best || Math.abs(c.t - e.t) < Math.abs(best.t - e.t)) best = c;
    }
    if (!best) return e;
    best.used = true;
    return { ...e, node: { session: best.s, id: best.id } };
  });
}

async function readLines(file: string): Promise<DomLine[]> {
  const text = await readFile(file, 'utf8');
  const out: DomLine[] = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as DomLine);
    } catch {
      /* a line cut off by a crash */
    }
  }
  return out;
}

/** Rewrites raw/events.jsonl with node ids from raw/dom/events.jsonl; returns how many clicks got one. */
export async function attachNodesOnDisk(rawDir: string): Promise<number> {
  let lines: DomLine[];
  try {
    lines = await readLines(join(rawDir, 'dom', 'events.jsonl'));
  } catch {
    return 0;
  }
  const eventsFile = join(rawDir, 'events.jsonl');
  const events = (await readFile(eventsFile, 'utf8'))
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => RecEventSchema.parse(JSON.parse(l)));
  const next = attachClickNodes(events, lines);
  const attached = next.filter((e, i) => e !== events[i]).length;
  if (attached) await writeFile(eventsFile, next.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return attached;
}
