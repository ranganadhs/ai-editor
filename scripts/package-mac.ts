import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildApp } from './build-app';
import { buildRecorder } from './build-recorder';
import { buildRender } from './build-render';
import { makeIcon } from './make-icon';

export const MIC_TEXT = 'AI Editor records your voice while you narrate a demo.';

/**
 * Builds `dist/mac/AI Editor-darwin-<arch>/AI Editor.app`. The app is a launcher for THIS checkout: it keeps using
 * this folder's models, tools/tts and node_modules, so it only works on this Mac, next to this folder.
 */
export async function packageMac(root: string): Promise<string> {
  const stage = join(root, 'dist', 'package-stage');
  await rm(stage, { recursive: true, force: true });
  await mkdir(join(stage, 'dist'), { recursive: true });
  await buildRecorder(root);
  await buildRender(root); // the packaged app renders with this bundle in the checkout
  await buildApp(root, join(stage, 'dist', 'app'), { bakedRoot: root });
  await cp(join(root, 'dist', 'recorder'), join(stage, 'dist', 'recorder'), { recursive: true });
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')) as { version: string };
  await writeFile(join(stage, 'package.json'), JSON.stringify({ name: 'ai-editor', productName: 'AI Editor', version: pkg.version, main: 'dist/app/main.cjs' }, null, 2));

  const icon = join(root, 'assets', 'icon.icns');
  if (!(await stat(icon).then(() => true, () => false))) await makeIcon(join(root, 'assets'));
  const electronVersion = (JSON.parse(await readFile(join(root, 'node_modules', 'electron', 'package.json'), 'utf8')) as { version: string }).version;

  const { packager } = await import('@electron/packager');
  const [appDir] = await packager({
    dir: stage,
    out: join(root, 'dist', 'mac'),
    name: 'AI Editor',
    platform: 'darwin',
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    electronVersion,
    overwrite: true,
    icon,
    appBundleId: 'com.personal.ai-editor',
    appCategoryType: 'public.app-category.video',
    extendInfo: { NSMicrophoneUsageDescription: MIC_TEXT },
    quiet: true,
  });
  return join(appDir, 'AI Editor.app');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  packageMac(resolve(import.meta.dirname, '..')).then(
    (p) => console.log(`app written to ${p}`),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
