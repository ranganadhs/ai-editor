import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { projectPaths } from '../project/paths';
import { ProjectMetaSchema, ScriptSchema } from '../project/types';

/** `approved`: the script is approved but no clip exists yet (a job was cancelled, failed or interrupted). */
export type ProjectStatus = 'needs-recovery' | 'recorded' | 'transcript-review' | 'script-review' | 'approved' | 'ready' | 'incomplete';

export interface ProjectSummary {
  id: string;
  root: string;
  name: string;
  createdAt: string;
  srcDurationMs: number | null;
  status: ProjectStatus;
}

const exists = (path: string) => stat(path).then(() => true, () => false);
const readJsonLoose = async (path: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
};

export async function projectStatus(root: string): Promise<ProjectStatus> {
  const p = projectPaths(root);
  if (!(await exists(p.meta))) return (await exists(join(p.root, 'raw', 'frames.jsonl'))) ? 'needs-recovery' : 'incomplete';
  if (!ProjectMetaSchema.safeParse(await readJsonLoose(p.meta)).success) return 'incomplete';
  if (await exists(p.final)) return 'ready';
  if (!(await exists(p.transcript))) return 'recorded';
  if (!(await exists(p.script))) return 'transcript-review';
  const script = ScriptSchema.safeParse(await readJsonLoose(p.script));
  if (script.success && script.data.status === 'draft') return 'script-review';
  if (script.success) return 'approved';
  return 'incomplete';
}

/** "2026-12-25-1000-add-a-customer" -> "add a customer" */
const nameFromId = (id: string) => id.replace(/^\d{4}-\d{2}-\d{2}-\d{4}-/, '').replace(/-/g, ' ');

async function summarize(base: string, id: string): Promise<ProjectSummary | null> {
  const root = join(base, id);
  const p = projectPaths(root);
  const hasMeta = await exists(p.meta);
  if (!hasMeta && !(await exists(join(root, 'raw', 'frames.jsonl')))) return null; // not one of ours

  const metaParsed = ProjectMetaSchema.safeParse(await readJsonLoose(p.meta));
  const session = (await readJsonLoose(join(root, 'raw', 'session.json'))) as { name?: string; clockStartEpochMs?: number } | null;
  const name = (metaParsed.success && metaParsed.data.name) || session?.name || nameFromId(id);
  const createdMs = Number.isFinite(session?.clockStartEpochMs) ? (session!.clockStartEpochMs as number) : (await stat(root)).birthtimeMs;
  return {
    id,
    root,
    name,
    createdAt: new Date(createdMs).toISOString(),
    srcDurationMs: metaParsed.success ? metaParsed.data.srcDurationMs : null,
    status: await projectStatus(root),
  };
}

/** Every recording and project under `baseDir`, newest first. A missing folder is an empty list. */
export async function listProjects(baseDir: string): Promise<ProjectSummary[]> {
  const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
  const out: ProjectSummary[] = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const s = await summarize(baseDir, e.name);
    if (s) out.push(s);
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
