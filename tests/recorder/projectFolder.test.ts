import { describe, expect, it } from 'vitest';
import { mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProjectFolder, slugify } from '../../src/recorder/projectFolder';

describe('slugify', () => {
  it('makes a url-safe slug', () => {
    expect(slugify('Add a customer — walkthrough!')).toBe('add-a-customer-walkthrough');
  });
  it('falls back to "recording" for an empty name', () => {
    expect(slugify('  !!! ')).toBe('recording');
  });
});

describe('createProjectFolder', () => {
  const when = new Date(2026, 11, 25, 21, 30);

  it('makes raw/ under the dated slug', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-proj-'));
    const { root, id } = await createProjectFolder(base, 'Add a customer', when);
    expect(id).toBe('2026-12-25-2130-add-a-customer');
    expect(root).toBe(join(base, id));
    expect((await stat(join(root, 'raw'))).isDirectory()).toBe(true);
  });

  it('two folders with the same name and minute get -2', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dp-proj-'));
    const a = await createProjectFolder(base, 'Same', when);
    const b = await createProjectFolder(base, 'Same', when);
    const c = await createProjectFolder(base, 'Same', when);
    expect(b.id).toBe(`${a.id}-2`);
    expect(c.id).toBe(`${a.id}-3`);
  });

  it('creates the base folder if it does not exist', async () => {
    const base = join(await mkdtemp(join(tmpdir(), 'dp-proj-')), 'nested', 'projects');
    const { root } = await createProjectFolder(base, 'x', when);
    expect((await stat(root)).isDirectory()).toBe(true);
  });
});
