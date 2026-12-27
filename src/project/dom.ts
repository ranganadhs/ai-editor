import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { projectPaths } from './paths';

/** One loaded document during the recording (a real navigation starts a new one; pushState does not). */
export const DomSessionSchema = z.object({
  id: z.string(),
  url: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  replayable: z.boolean(),
  reasons: z.array(z.string()),
});
export type DomSession = z.infer<typeof DomSessionSchema>;

export const DomSessionsFileSchema = z.object({ sessions: z.array(DomSessionSchema) });

export const AssetEntrySchema = z.object({ file: z.string(), mime: z.string(), status: z.number() });
export const AssetIndexSchema = z.record(z.string(), AssetEntrySchema);
export type AssetIndex = z.infer<typeof AssetIndexSchema>;

/** One line of raw/dom/events.jsonl: the rrweb event `e` of page session `s` at recording time `t` (ms). */
export interface DomLine {
  s: string;
  t: number;
  e: { type: number; timestamp: number; data?: unknown };
}

/** The recorded page sessions, or null when the project has no DOM recording. */
export async function readDomSessions(root: string): Promise<DomSession[] | null> {
  let text: string;
  try {
    text = await readFile(projectPaths(root).domSessions, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw e;
  }
  return DomSessionsFileSchema.parse(JSON.parse(text)).sessions;
}

export async function readDomEvents(eventsFile: string, sessionId: string): Promise<DomLine[]> {
  const text = await readFile(eventsFile, 'utf8');
  const out: DomLine[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const parsed = JSON.parse(line) as DomLine;
    if (parsed.s === sessionId) out.push(parsed);
  }
  return out;
}
