import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Bundles every recorder piece that runs inside Electron (main process, preloads, hidden audio window). */
export async function buildRecorder(root: string): Promise<string> {
  const src = join(root, 'src', 'recorder');
  const out = resolve(root, 'dist', 'recorder');
  await mkdir(out, { recursive: true });
  const node = { bundle: true, platform: 'node' as const, format: 'cjs' as const, external: ['electron'], logLevel: 'warning' as const };
  await build({ ...node, entryPoints: [join(src, 'harness.ts')], outfile: join(out, 'harness.cjs') });
  await build({ ...node, entryPoints: [join(src, 'events', 'page-script.ts')], outfile: join(out, 'page-script.cjs') });
  await build({ ...node, entryPoints: [join(src, 'audio-preload.ts')], outfile: join(out, 'audio-preload.cjs') });
  await build({
    entryPoints: [join(src, 'audio-renderer.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    outfile: join(out, 'audio-renderer.js'),
    logLevel: 'warning',
  });
  await build({
    entryPoints: [join(src, 'dom', 'page.ts')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    minify: true,
    outfile: join(out, 'dom-page.js'),
    logLevel: 'warning',
  });
  await copyFile(join(src, 'audio.html'), join(out, 'audio.html'));

  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildRecorder(resolve(import.meta.dirname, '..')).then(
    (out) => console.log(`recorder bundle written to ${out}`),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
