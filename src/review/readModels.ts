import type { ZodType } from 'zod';
import { projectPaths } from '../project/paths';
import { readEvents, readJson } from '../project/store';
import { ProjectMetaSchema, ScriptSchema, TranscriptSchema, type GlossaryEntry, type Script } from '../project/types';
import { suggestWords, type Suggestion } from './suggest';
import { DEFAULT_UNSURE_THRESHOLD, transcriptLines, unsureGroups, type TranscriptLine, type UnsureGroup } from './transcript';

/** Reads a project file; a file that is not there yet says which stage has to run first. */
async function readOrExplain<T>(path: string, schema: ZodType<T, any, any>, stage: string): Promise<T> {
  try {
    return await readJson(path, schema);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${path} does not exist yet; run the ${stage} stage first`);
    throw e;
  }
}

export interface TranscriptReview {
  lines: TranscriptLine[];
  groups: (UnsureGroup & { suggestions: Suggestion[] })[];
  /** Number of words in doubt (not groups). */
  unsureCount: number;
  threshold: number;
  /** The project's glossary, so the screen can show what the recognizer has been taught. */
  glossary: GlossaryEntry[];
}

/** Everything the "Check what we heard" screen shows. */
export async function getTranscriptReview(root: string, threshold?: number): Promise<TranscriptReview> {
  const p = projectPaths(root);
  const transcript = await readOrExplain(p.transcript, TranscriptSchema, 'transcribe');
  const meta = await readJson(p.meta, ProjectMetaSchema);
  const events = await readEvents(p.events).catch(() => []);
  const limit = threshold ?? meta.settings?.confidenceThreshold ?? DEFAULT_UNSURE_THRESHOLD;
  const groups = unsureGroups(transcript, limit).map((g) => ({
    ...g,
    suggestions: suggestWords(g.text, { events, glossary: meta.glossary, transcript }),
  }));
  return {
    lines: transcriptLines(transcript),
    groups,
    unsureCount: groups.reduce((n, g) => n + g.count, 0),
    threshold: limit,
    glossary: meta.glossary,
  };
}

export interface ScriptReview {
  status: Script['status'];
  beats: (Script['beats'][number] & { raw: string })[];
  dropped: NonNullable<Script['dropped']>;
  warnings: string[];
  summary: { lines: number; seconds: number };
}

const WORDS_PER_SECOND = 2.5;

/** Everything the "Review script" screen shows. */
export async function getScriptReview(root: string): Promise<ScriptReview> {
  const script = await readOrExplain(projectPaths(root).script, ScriptSchema, 'rewrite');
  const words = script.beats.reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0);
  return {
    status: script.status,
    beats: script.beats.map((b) => ({ ...b, raw: b.raw ?? '' })),
    dropped: script.dropped ?? [],
    warnings: script.warnings ?? [],
    summary: { lines: script.beats.length, seconds: Math.round(words / WORDS_PER_SECOND) },
  };
}
