import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ZodType } from 'zod';
import { RecEventSchema, type RecEvent } from './types';

export async function readJson<T>(path: string, schema: ZodType<T, any, any>): Promise<T> {
  const raw = await readFile(path, 'utf8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${path}: invalid JSON (${(e as Error).message})`);
  }
  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new Error(`${path}: ${result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return result.data;
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(value, null, 2) + '\n');
}

export async function readEvents(path: string): Promise<RecEvent[]> {
  const raw = await readFile(path, 'utf8');
  const events: RecEvent[] = [];
  raw.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch (e) {
      throw new Error(`${path}:${i + 1}: invalid JSON`);
    }
    const r = RecEventSchema.safeParse(parsed);
    if (!r.success) throw new Error(`${path}:${i + 1}: unsupported event (${r.error.issues[0]?.message})`);
    events.push(r.data);
  });
  return events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => a.e.t - b.e.t || a.i - b.i)
    .map((x) => x.e);
}
