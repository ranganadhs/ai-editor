import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function buildRender(root: string): Promise<string> {
  // loaded on demand: the app's bundled main process must never need esbuild's JavaScript API
  const { build } = await import('esbuild');
  const src = join(root, 'src', 'render');
  const out = resolve(root, 'dist', 'render');
  await mkdir(out, { recursive: true });
  await build({ entryPoints: [join(src, 'main.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(out, 'main.cjs'), logLevel: 'warning' });
  await build({ entryPoints: [join(src, 'preload.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(out, 'preload.cjs'), logLevel: 'warning' });
  await build({ entryPoints: [join(src, 'page.ts')], bundle: true, platform: 'browser', format: 'iife', outfile: join(out, 'page.js'), logLevel: 'warning' });
  await build({ entryPoints: [join(src, 'replayPage.ts')], bundle: true, platform: 'browser', format: 'iife', outfile: join(out, 'replay.js'), logLevel: 'warning' });
  await build({ entryPoints: [join(src, 'replay-harness.ts')], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: join(out, 'replay-harness.cjs'), logLevel: 'warning' });
  await copyFile(join(src, 'page.html'), join(out, 'page.html'));
  await copyFile(join(src, 'replay.html'), join(out, 'replay.html'));
  await copyFile(join(root, 'node_modules', 'rrweb', 'dist', 'style.css'), join(out, 'replay.css'));
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildRender(resolve(import.meta.dirname, '..')).then((out) => console.log(`render bundle written to ${out}`), (e) => { console.error(e); process.exit(1); });
}
