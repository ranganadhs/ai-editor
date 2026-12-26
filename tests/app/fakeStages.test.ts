import { describe, expect, it } from 'vitest';
import { access, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeStageFns } from '../../src/app/service/fakeStages';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { ScriptSchema, TimeMapSchema, ZoomPlanSchema } from '../../src/project/types';

const ctx = { report: () => {}, signal: new AbortController().signal };
const exists = (p: string) => access(p).then(() => true, () => false);

describe('fakeStageFns', () => {
  it('walks a project from transcript to a playable clip without any model', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-fake-'));
    const p = projectPaths(root);
    const f = fakeStageFns();
    await writeJson(p.transcript, { words: [{ text: 'Add', start: 0, end: 300 }, { text: 'customer.', start: 400, end: 900 }] });
    await f.rewrite(root, ctx);
    const script = await readJson(p.script, ScriptSchema);
    expect(script.status).toBe('draft');
    expect(script.beats).toHaveLength(1);
    expect(script.beats[0]).toMatchObject({ text: 'Add customer.', srcStart: 0, srcEnd: 900 });
    await f.retime(root, ctx);
    expect((await readJson(p.timeMap, TimeMapSchema)).totalOutMs).toBe(900);
    await f.zoom(root, ctx);
    expect((await readJson(p.zoomPlan, ZoomPlanSchema)).keyframes.length).toBeGreaterThan(1);
    await f.render(root, ctx);
    expect(await exists(p.final)).toBe(true);
  }, 60_000);

  it('an empty transcript gives an empty script', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-fake-'));
    const p = projectPaths(root);
    await writeJson(p.transcript, { words: [] });
    await fakeStageFns().rewrite(root, ctx);
    expect((await readJson(p.script, ScriptSchema)).beats).toEqual([]);
  });
});
