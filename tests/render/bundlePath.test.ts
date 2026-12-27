import { describe, expect, it } from 'vitest';
import { bundleFile } from '../../src/render/bundlePath';

const dir = '/opt/app/dist/render';

describe('bundleFile', () => {
  it('serves the three files of the replay page', () => {
    expect(bundleFile(dir, 'replay.html')).toBe('/opt/app/dist/render/replay.html');
    expect(bundleFile(dir, 'replay.js')).toBe('/opt/app/dist/render/replay.js');
    expect(bundleFile(dir, 'replay.css')).toBe('/opt/app/dist/render/replay.css');
  });

  it('refuses anything else in the bundle folder', () => {
    expect(bundleFile(dir, 'main.cjs')).toBeNull();
    expect(bundleFile(dir, 'page.html')).toBeNull();
    expect(bundleFile(dir, '')).toBeNull();
  });

  it('refuses paths that climb out of the bundle folder, however they are written', () => {
    for (const name of ['../../etc/passwd', '..%2F..%2Fetc%2Fpasswd', 'replay.html/../../secret', '/etc/passwd', 'sub/../replay.html', '..\\replay.html']) {
      expect(bundleFile(dir, name), name).toBeNull();
    }
  });
});
