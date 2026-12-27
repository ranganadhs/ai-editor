import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DomSessionsFileSchema, readDomEvents, readDomSessions } from '../../src/project/dom';
import { projectPaths } from '../../src/project/paths';

const session = { id: 'a1', url: 'http://x/', startMs: 0, endMs: 1000, replayable: true, reasons: [] };

describe('dom project files', () => {
  it('parses a sessions file', () => {
    expect(DomSessionsFileSchema.parse({ sessions: [session] }).sessions[0].id).toBe('a1');
  });

  it('rejects a session without replayable', () => {
    const { replayable: _r, ...bad } = session;
    expect(DomSessionsFileSchema.safeParse({ sessions: [bad] }).success).toBe(false);
  });

  it('readDomSessions returns null when raw/dom/sessions.json is absent', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-dom-'));
    expect(await readDomSessions(root)).toBeNull();
  });

  it('readDomSessions reads the sessions when present', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-dom-'));
    const p = projectPaths(root);
    await mkdir(p.domDir, { recursive: true });
    await writeFile(p.domSessions, JSON.stringify({ sessions: [session] }));
    expect(await readDomSessions(root)).toEqual([session]);
  });

  it('readDomEvents returns only the lines of the requested session in file order', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dp-dom-'));
    const p = projectPaths(root);
    await mkdir(p.domDir, { recursive: true });
    const line = (s: string, t: number) => JSON.stringify({ s, t, e: { type: 3, timestamp: 1000 + t } });
    await writeFile(p.domEvents, [line('a', 0), line('b', 5), line('a', 10), ''].join('\n'));
    const lines = await readDomEvents(p.domEvents, 'a');
    expect(lines.map((l) => l.t)).toEqual([0, 10]);
  });

  it('projectPaths exposes the dom paths under raw/dom', () => {
    const p = projectPaths('/tmp/proj');
    expect(p.domDir).toBe('/tmp/proj/raw/dom');
    expect(p.domEvents).toBe('/tmp/proj/raw/dom/events.jsonl');
    expect(p.domSessions).toBe('/tmp/proj/raw/dom/sessions.json');
    expect(p.domAssetsDir).toBe('/tmp/proj/raw/dom/assets');
    expect(p.domAssetIndex).toBe('/tmp/proj/raw/dom/assets.json');
  });
});
