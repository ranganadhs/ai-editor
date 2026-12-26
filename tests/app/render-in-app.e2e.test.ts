import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { buildApp } from '../../scripts/build-app';
import { PKG_ROOT } from '../../src/config';
import { probe } from '../../src/lib/ffmpeg';
import { renderReadyProject, runPipelineInApp } from './helpers/renderProject';

/** The real render stage, run inside the built Electron app (not through vitest), so what the app bundles is what is tested. */
describe.skipIf(!process.env.RUN_INTEGRATION)('rendering from inside the app', () => {
  it('Make the clip works in the built app: retime, zoom and render produce a playable clip', async () => {
    await buildApp(PKG_ROOT);
    const { root, p } = await renderReadyProject();
    const electron = createRequire(import.meta.url)('electron') as unknown as string;
    const result = await runPipelineInApp(electron, [join(PKG_ROOT, 'dist', 'app', 'main.cjs')], root, process.env as Record<string, string>);
    expect(result.error).toBeUndefined();
    expect(result.ran).toEqual(['retime', 'zoom', 'render']);
    expect(await probe(p.final)).toMatchObject({ videoCodec: 'h264', hasAudio: true });
  }, 600_000);
});
