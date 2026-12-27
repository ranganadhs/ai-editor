import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DomSessionsFileSchema, type DomLine, type DomSession } from '../../project/dom';
import type { DomSummary } from './domRecorder';

const exists = (path: string) => readFile(path).then(() => true, () => false);

async function readLines(file: string): Promise<DomLine[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return [];
  }
  const out: DomLine[] = [];
  for (const l of text.split('\n')) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l) as DomLine);
    } catch {
      /* a line cut off by the crash */
    }
  }
  return out;
}

/**
 * An interrupted recording keeps raw/dom/events.jsonl but never wrote sessions.json. Rebuilds it from the lines;
 * the pages' blockers and saved assets are unknown, so every session is marked non-replayable (pixel frames are used).
 */
export async function recoverDomSessions(rawDir: string): Promise<void> {
  const dir = join(rawDir, 'dom');
  if (await exists(join(dir, 'sessions.json'))) return;
  const lines = await readLines(join(dir, 'events.jsonl'));
  if (!lines.length) return;
  const bySession = new Map<string, DomSession>();
  for (const { s, t } of lines) {
    const cur = bySession.get(s);
    if (!cur) bySession.set(s, { id: s, url: '', startMs: t, endMs: t, replayable: false, reasons: ['recovered'] });
    else {
      cur.startMs = Math.min(cur.startMs, t);
      cur.endMs = Math.max(cur.endMs, t);
    }
  }
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'sessions.json'), JSON.stringify({ sessions: [...bySession.values()] }, null, 2));
  if (!(await exists(join(dir, 'assets.json')))) await writeFile(join(dir, 'assets.json'), '{}');
}

/** What a finished DOM recording looks like on disk, or null when there is none. */
export async function readDomSummary(rawDir: string): Promise<DomSummary | null> {
  const dir = join(rawDir, 'dom');
  let sessions: DomSession[];
  try {
    sessions = DomSessionsFileSchema.parse(JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8'))).sessions;
  } catch {
    return null;
  }
  const eventCount = (await readLines(join(dir, 'events.jsonl'))).length;
  return { sessions, eventCount, replayable: sessions.some((s) => s.replayable) };
}
