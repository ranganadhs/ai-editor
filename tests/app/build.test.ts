import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildApp } from '../../scripts/build-app';

describe('buildApp', () => {
  it('writes main, preload, renderer, styles and html', async () => {
    const out = await mkdtemp(join(tmpdir(), 'dp-app-build-'));
    await buildApp(resolve(import.meta.dirname, '..', '..'), out);
    for (const f of ['main.cjs', 'preload.cjs', 'renderer.js', 'styles.css', 'index.html']) {
      expect((await stat(join(out, f))).size, f).toBeGreaterThan(0);
    }
    expect(await readFile(join(out, 'styles.css'), 'utf8')).toContain('.bg-surface');
  }, 120_000);
});
