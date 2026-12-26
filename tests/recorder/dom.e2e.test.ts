import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { DomSessionsFileSchema, readDomEvents } from '../../src/project/dom';
import { probe } from '../../src/lib/ffmpeg';
import { projectPaths } from '../../src/project/paths';
import { readEvents, readJson } from '../../src/project/store';
import { ProjectMetaSchema } from '../../src/project/types';
import { runHarness } from './helpers';

const sessionsOf = async (root: string) => DomSessionsFileSchema.parse(JSON.parse(await readFile(projectPaths(root).domSessions, 'utf8'))).sessions;

describe.skipIf(!process.env.RUN_INTEGRATION)('DOM recording (real Electron)', () => {
  it('dom-basic: the page, its assets and a 2x video are recorded', async () => {
    const r = await runHarness('dom-basic');
    const p = projectPaths(r.root);
    const meta = await readJson(p.meta, ProjectMetaSchema);
    expect(meta).toMatchObject({ domRecording: true, viewport: { width: 1280, height: 720, dpr: 2 } });

    const sessions = await sessionsOf(r.root);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ replayable: true, reasons: [] });
    expect(sessions[0].url.endsWith('page-dom.html')).toBe(true);

    const lines = await readDomEvents(p.domEvents, sessions[0].id);
    expect(lines.some((l) => l.e.type === 2)).toBe(true); // a full snapshot
    expect(lines.some((l) => l.e.type === 3)).toBe(true); // and incremental changes (typing, scrolling)
    for (let i = 1; i < lines.length; i++) expect(lines[i].t).toBeGreaterThanOrEqual(lines[i - 1].t - 5);

    const index = JSON.parse(await readFile(p.domAssetIndex, 'utf8')) as Record<string, { file: string }>;
    expect(Object.keys(index).some((u) => u.endsWith('logo.png'))).toBe(true);

    expect(await probe(p.video)).toMatchObject({ width: 2560, height: 1440, videoCodec: 'h264' });

    // the click on the button is tied to a node that exists in the recorded page
    const events = await readEvents(p.events);
    const buttonClick = events.find((e) => e.type === 'click' && e.selector === 'button#go');
    expect(buttonClick).toBeDefined();
    const node = buttonClick?.type === 'click' ? buttonClick.node : undefined;
    expect(node?.session).toBe(sessions[0].id);
    const snapshot = lines.find((l) => l.e.type === 2)!.e.data as { node: unknown };
    const ids = new Set<number>();
    const walk = (n: any) => {
      if (typeof n?.id === 'number') ids.add(n.id);
      for (const c of n?.childNodes ?? []) walk(c);
    };
    walk(snapshot.node);
    expect(ids.has(node!.id)).toBe(true);
  }, 120_000);

  it('dom-blockers: a visible canvas makes the page session non-replayable and the video still exists', async () => {
    const r = await runHarness('dom-blockers');
    const sessions = await sessionsOf(r.root);
    expect(sessions[0]).toMatchObject({ replayable: false });
    expect(sessions[0].reasons).toContain('canvas');
    expect((await probe(projectPaths(r.root).video)).durationMs).toBeGreaterThan(1000);
  }, 120_000);

  it('dom-blank: a recording that never loads a page has domRecording false and still succeeds', async () => {
    const r = await runHarness('dom-blank');
    const meta = await readJson(projectPaths(r.root).meta, ProjectMetaSchema);
    expect(meta.domRecording).toBe(false);
  }, 120_000);

  it('dom-nav: a real navigation starts a new page session, pushState does not', async () => {
    const nav = await runHarness('dom-nav');
    expect((await sessionsOf(nav.root)).map((s) => s.url.split('/').pop())).toEqual(['page-a.html', 'page-b.html']);
    const spa = await runHarness('dom-spa');
    expect(await sessionsOf(spa.root)).toHaveLength(1);
  }, 180_000);
});
