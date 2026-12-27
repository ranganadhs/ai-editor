import { beforeAll, describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { DomSessionsFileSchema, readDomEvents, type DomSession } from '../../src/project/dom';
import { probe } from '../../src/lib/ffmpeg';
import { projectPaths } from '../../src/project/paths';
import { readEvents, readJson } from '../../src/project/store';
import { ProjectMetaSchema } from '../../src/project/types';
import { runHarness, type HarnessResult } from './helpers';

const sessionsOf = async (root: string) => DomSessionsFileSchema.parse(JSON.parse(await readFile(projectPaths(root).domSessions, 'utf8'))).sessions;
const page = (s: DomSession) => new URL(s.url).pathname.split('/').pop();

describe.skipIf(!process.env.RUN_INTEGRATION)('DOM recording of the demo app (real Electron)', () => {
  let r: HarnessResult;
  let sessions: DomSession[];
  beforeAll(async () => {
    r = await runHarness('demo-flow');
    sessions = await sessionsOf(r.root);
  }, 240_000);

  it('records one page session per real navigation, and in-page route changes do not add one', () => {
    // login -> dashboard -> students (pagination uses pushState) -> analytics -> settings -> help
    expect(sessions.map(page)).toEqual(['index.html', 'dashboard.html', 'students.html', 'analytics.html', 'settings.html', 'help.html']);
    for (let i = 1; i < sessions.length; i++) expect(sessions[i].startMs).toBe(sessions[i - 1].endMs);
  });

  it('marks pages with a canvas, a cross-origin iframe, a video or a closed shadow root as non-replayable, and the rest replayable', () => {
    const by = Object.fromEntries(sessions.map((s) => [page(s)!, s]));
    for (const name of ['index.html', 'dashboard.html', 'students.html', 'settings.html']) expect(by[name], name).toMatchObject({ replayable: true, reasons: [] });
    expect(by['analytics.html']).toMatchObject({ replayable: false, reasons: ['canvas'] });
    expect(by['help.html'].replayable).toBe(false);
    expect(by['help.html'].reasons).toEqual(expect.arrayContaining(['iframe-cross-origin', 'media', 'closed-shadow-root']));
  });

  it('writes project.json for a 2x DOM recording and a 2560x1440 video', async () => {
    const p = projectPaths(r.root);
    expect(await readJson(p.meta, ProjectMetaSchema)).toMatchObject({ domRecording: true, viewport: { width: 1280, height: 720, dpr: 2 } });
    expect(await probe(p.video)).toMatchObject({ width: 2560, height: 1440, videoCodec: 'h264' });
  });

  it('saves the images the pages showed, and not the video', async () => {
    const index = JSON.parse(await readFile(projectPaths(r.root).domAssetIndex, 'utf8')) as Record<string, unknown>;
    const urls = Object.keys(index);
    expect(urls.some((u) => u.endsWith('/img/logo.png'))).toBe(true);
    // the avatar has a srcset: the 2x recording fetched only the 2x candidate
    expect(urls.some((u) => u.endsWith('/img/avatar-2x.svg'))).toBe(true);
    expect(urls.some((u) => u.endsWith('tour.mp4'))).toBe(false);
  });

  it('each session has a full snapshot and its events are in time order', async () => {
    const p = projectPaths(r.root);
    for (const s of sessions) {
      const lines = await readDomEvents(p.domEvents, s.id);
      expect(lines.some((l) => l.e.type === 2), page(s)).toBe(true);
      for (let i = 1; i < lines.length; i++) expect(lines[i].t).toBeGreaterThanOrEqual(lines[i - 1].t - 5);
    }
  });

  it('a typed password never reaches the recording, while ordinary typed text does', async () => {
    const raw = await readFile(projectPaths(r.root).domEvents, 'utf8');
    expect(raw).not.toContain('S3cretPassw0rd!');
    expect(raw).toContain('priya.sharma@acme.test');
  });

  it('clicks on page elements are tied to nodes that exist in the recorded page', async () => {
    const p = projectPaths(r.root);
    const events = await readEvents(p.events);
    const link = events.find((e) => e.type === 'click' && e.selector === 'a' && e.text?.includes('Students'));
    expect(link, 'the sidebar link click').toBeDefined();
    const clicksWithNode = events.filter((e) => e.type === 'click' && e.node);
    expect(clicksWithNode.length).toBeGreaterThanOrEqual(10);
    const known = new Map<string, Set<number>>();
    for (const s of sessions) {
      const snap = (await readDomEvents(p.domEvents, s.id)).find((l) => l.e.type === 2)!;
      const ids = new Set<number>();
      const walk = (n: any) => {
        if (typeof n?.id === 'number') ids.add(n.id);
        for (const c of n?.childNodes ?? []) walk(c);
      };
      walk((snap.e.data as { node: unknown }).node);
      known.set(s.id, ids);
    }
    // nodes can be added after the snapshot (the table rows, the modal fields), so only the sidebar link is pinned to the snapshot
    if (link?.type === 'click' && link.node) expect(known.get(link.node.session)?.has(link.node.id)).toBe(true);
  });

  it('the harness reports the moments it passed, in order', () => {
    const marks = r.page.marks as { name: string; epochMs: number }[];
    expect(marks.map((m) => m.name)).toEqual(expect.arrayContaining(['login-errors', 'dashboard-skeleton', 'dashboard-loaded', 'modal-open', 'toast-shown', 'analytics', 'help']));
    for (let i = 1; i < marks.length; i++) expect(marks[i].epochMs).toBeGreaterThanOrEqual(marks[i - 1].epochMs);
  });
});

describe.skipIf(!process.env.RUN_INTEGRATION)('DOM recording edge cases (real Electron)', () => {
  it('dom-late: a chart that appeared and disappeared mid-page still makes the page non-replayable', async () => {
    const late = await runHarness('dom-late');
    const [s] = await sessionsOf(late.root);
    expect(s).toMatchObject({ replayable: false });
    expect(s.reasons).toContain('canvas');
  }, 120_000);

  it('dom-blank: a recording that never loads a page has domRecording false and still succeeds', async () => {
    const blank = await runHarness('dom-blank');
    expect((await readJson(projectPaths(blank.root).meta, ProjectMetaSchema)).domRecording).toBe(false);
  }, 120_000);

  it('dom-nav and dom-spa: a real navigation starts a new page session, pushState does not', async () => {
    const nav = await runHarness('dom-nav');
    expect((await sessionsOf(nav.root)).map((s) => s.url.split('/').pop())).toEqual(['page-a.html', 'page-b.html']);
    const spa = await runHarness('dom-spa');
    expect(await sessionsOf(spa.root)).toHaveLength(1);
  }, 180_000);
});
