import { describe, expect, it } from 'vitest';
import { resolveElectronBinary } from '../../src/stages/render';

describe('resolveElectronBinary', () => {
  const base = { pkgRoot: '/repo/', execPath: '/Applications/AI Editor.app/Contents/MacOS/AI Editor', readFile: () => 'Electron.app/Contents/MacOS/Electron', requireElectron: () => '/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron' };

  it('uses the npm electron binary when running from the command line (no electron runtime)', () => {
    expect(resolveElectronBinary({ ...base, isElectron: false, defaultApp: false })).toBe('/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  });
  it('uses the running binary when started as `electron main.cjs` (dev app)', () => {
    expect(resolveElectronBinary({ ...base, isElectron: true, defaultApp: true })).toBe(base.execPath);
  });
  it('a packaged app cannot run a script, so it uses the electron in the checkout', () => {
    expect(resolveElectronBinary({ ...base, isElectron: true, defaultApp: false })).toBe('/repo/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  });
  it('says so when electron is not installed', () => {
    expect(() => resolveElectronBinary({ ...base, isElectron: true, defaultApp: false, readFile: () => { throw new Error('ENOENT'); } })).toThrow('electron is not installed; run: npm install');
  });
});
