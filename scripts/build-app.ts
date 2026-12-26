import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCommand } from '../src/lib/exec';
import { buildRecorder } from './build-recorder';
import { buildRender } from './build-render';

/**
 * Bundles the desktop app: Electron main + preload, the React renderer, the Tailwind stylesheet and the html page.
 * `bakedRoot` (packaging) fixes the checkout the engine resolves models, tools and node_modules from.
 * `outDir` is only overridden by tests and packaging; the real build also bundles the recorder pieces main loads at run time.
 */
export async function buildApp(root: string, outDir?: string, opts: { bakedRoot?: string } = {}): Promise<string> {
  const out = outDir ?? resolve(root, 'dist', 'app');
  if (!outDir) {
    await buildRecorder(root);
    await buildRender(root); // the app renders with this prebuilt bundle (esbuild cannot run inside it)
  }
  await mkdir(out, { recursive: true });
  const src = join(root, 'src', 'app');
  const node = { bundle: true, platform: 'node' as const, format: 'cjs' as const, external: ['electron'], logLevel: 'warning' as const };
  // the engine reads import.meta.url to find the package root; in a CommonJS bundle point it at <root>/src/<file>
  const metaUrl = {
    define: { 'import.meta.url': '__aiEditorMetaUrl' },
    banner: {
      js: opts.bakedRoot
        ? // a packaged app lives elsewhere: point at the checkout that holds the models, tools and node_modules
          `const __aiEditorMetaUrl = ${JSON.stringify(pathToFileURL(join(opts.bakedRoot, 'src', 'index.js')).href)};`
        : "const __aiEditorMetaUrl = require('node:url').pathToFileURL(require('node:path').join(__dirname, '..', '..', 'src', 'index.js')).href;",
    },
  };
  await build({ ...node, ...metaUrl, external: ['electron', 'esbuild'], entryPoints: [join(src, 'main.ts')], outfile: join(out, 'main.cjs') });
  await build({ ...node, entryPoints: [join(src, 'preload.ts')], outfile: join(out, 'preload.cjs') });
  await build({
    entryPoints: [join(src, 'renderer', 'main.tsx')],
    bundle: true,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    outfile: join(out, 'renderer.js'),
    logLevel: 'warning',
  });
  const css = await runCommand(
    join(root, 'node_modules', '.bin', 'tailwindcss'),
    ['-i', join(src, 'renderer', 'styles.css'), '-o', join(out, 'styles.css')],
    { cwd: root },
  );
  if (css.code !== 0) throw new Error(`tailwind failed: ${css.stderr.trim().split('\n').slice(-3).join(' ')}`);
  await copyFile(join(src, 'renderer', 'index.html'), join(out, 'index.html'));
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildApp(resolve(import.meta.dirname, '..')).then(
    (out) => console.log(`app bundle written to ${out}`),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
