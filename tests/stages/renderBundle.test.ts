import { describe, expect, it, vi } from 'vitest';
import { renderBundleDir } from '../../src/stages/render';

describe('renderBundleDir', () => {
  it('inside the app it uses the prebuilt bundle and never calls esbuild', async () => {
    const build = vi.fn(async () => '/built');
    expect(await renderBundleDir({ isElectron: true, pkgRoot: '/repo/', exists: () => true, build })).toBe('/repo/dist/render');
    expect(build).not.toHaveBeenCalled();
  });
  it('inside the app with no prebuilt bundle it says what to run', async () => {
    await expect(renderBundleDir({ isElectron: true, pkgRoot: '/repo/', exists: () => false, build: async () => '/x' })).rejects.toThrow('npm run build:render');
  });
  it('from the command line it builds a fresh bundle, so edits to src/render are never ignored', async () => {
    const build = vi.fn(async () => '/built');
    expect(await renderBundleDir({ isElectron: false, pkgRoot: '/repo/', exists: () => true, build })).toBe('/built');
    expect(build).toHaveBeenCalledWith('/repo/');
  });
});
