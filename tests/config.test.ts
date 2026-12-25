import { describe, expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DEFAULTS, FETCH_MODELS, PKG_ROOT } from '../src/config';
import { checkTools } from '../src/doctor';
import { runCommand } from '../src/lib/exec';

describe('config paths', () => {
  it('are absolute and anchored at the package root, not the current directory', () => {
    expect(existsSync(join(PKG_ROOT, 'package.json'))).toBe(true);
    for (const p of [DEFAULTS.whisperModel, DEFAULTS.ttsModelDir, DEFAULTS.ttsPython, FETCH_MODELS]) {
      expect(isAbsolute(p)).toBe(true);
      expect(p.startsWith(PKG_ROOT)).toBe(true);
    }
  });

  it('doctor gives the same model answers from another working directory', async () => {
    const fakeFetch = (async () => ({ ok: true, json: async () => ({ models: [] }) }) as Response) as typeof fetch;
    const here = await checkTools(runCommand, fakeFetch, DEFAULTS);
    const cwd = process.cwd();
    process.chdir(tmpdir());
    try {
      const there = await checkTools(runCommand, fakeFetch, DEFAULTS);
      const pick = (r: typeof here) => r.filter((c) => /model|voices|python/.test(c.name)).map((c) => [c.name, c.ok]);
      expect(pick(there)).toEqual(pick(here));
    } finally {
      process.chdir(cwd);
    }
  });
});
