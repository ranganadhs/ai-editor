import { join } from 'node:path';

/** The only files the replay page needs from its own bundle folder. */
const ALLOWED = new Set(['replay.html', 'replay.js', 'replay.css']);

/**
 * Maps a requested name (already URL-decoded once) to a file in the bundle folder, or null. A name is accepted only if
 * it is exactly one of the replay page's own files, so no spelling of `..` can reach anything else on disk.
 */
export function bundleFile(bundleDir: string, name: string): string | null {
  return ALLOWED.has(name) ? join(bundleDir, name) : null;
}
