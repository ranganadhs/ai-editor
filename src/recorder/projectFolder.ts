import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';

export function slugify(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'recording';
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Creates `<baseDir>/<yyyy-mm-dd-hhmm>-<slug>/raw` and never reuses an existing folder. */
export async function createProjectFolder(
  baseDir: string,
  name: string,
  now: Date = new Date(),
): Promise<{ root: string; id: string }> {
  await mkdir(baseDir, { recursive: true });
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const base = `${stamp}-${slugify(name)}`;
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : `${base}-${n}`;
    const root = join(baseDir, id);
    try {
      await mkdir(root);
      await mkdir(join(root, 'raw'));
      return { root, id };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}
