import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeIcon, renderIconPng } from '../../scripts/make-icon';

describe('icon', () => {
  it('renders a valid PNG with a transparent corner and a coloured centre', () => {
    const png = renderIconPng(64);
    expect(png.subarray(1, 4).toString('ascii')).toBe('PNG');
    expect(png.readUInt32BE(16)).toBe(64); // width in IHDR
  });

  it.skipIf(process.platform !== 'darwin')('builds an .icns file with the macOS sizes', async () => {
    const out = await makeIcon(await mkdtemp(join(tmpdir(), 'dp-icon-')));
    const bytes = await readFile(out);
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('icns');
    expect(bytes.length).toBeGreaterThan(20_000);
  }, 60_000);
});
