import { describe, expect, it } from 'vitest';
import { METHODS, SUBSCRIPTIONS } from '../../src/app/api';
import { buildHandlers } from '../../src/app/handlers';

describe('buildHandlers', () => {
  it('answers every request method, and not the event subscription', () => {
    const h = buildHandlers({ projectsDir: '/data/projects', service: {} as never, record: {} as never, reveal: () => {} });
    expect(Object.keys(h).sort()).toEqual(METHODS.filter((m) => !(m in SUBSCRIPTIONS)).sort());
  });

  it('routes a call to the right object', async () => {
    const seen: string[] = [];
    const h = buildHandlers({
      projectsDir: '/data/projects',
      service: { jobs: { cancel: async (r: string) => (seen.push(`cancel:${r}`), true) } } as never,
      record: { go: async (u: string) => void seen.push(`go:${u}`) } as never,
      reveal: (p) => void seen.push(`reveal:${p}`),
    });
    await h['jobs.cancel']('/data/projects/p');
    await h['record.go']('x.test');
    await h['projects.reveal']('/q');
    expect(seen).toEqual(['cancel:/data/projects/p', 'go:x.test', 'reveal:/q']);
  });
});

describe('buildHandlers: project folders only', () => {
  const mk = () => {
    const seen: string[] = [];
    const h = buildHandlers({
      projectsDir: '/data/projects',
      service: { jobs: { cancel: async (r: string) => (seen.push(r), true) }, projects: { recover: async () => {} } } as never,
      record: {} as never,
      reveal: () => {},
    });
    return { h, seen };
  };
  it('accepts a folder directly inside the projects folder', async () => {
    const { h, seen } = mk();
    await h['jobs.cancel']('/data/projects/2026-12-26-1000-demo');
    expect(seen).toEqual(['/data/projects/2026-12-26-1000-demo']);
  });
  it.each(['/etc', '/data/projects', '/data/projects/a/b', '/data/projects/../secrets/x', 'relative/path', ''])('rejects %j', async (bad) => {
    const { h, seen } = mk();
    await expect(Promise.resolve().then(() => h['jobs.cancel'](bad))).rejects.toThrow('Not a project folder.');
    expect(seen).toEqual([]);
  });
  it('rejects a non-string root', async () => {
    const { h } = mk();
    await expect(Promise.resolve().then(() => h['projects.recover'](42 as never))).rejects.toThrow('Not a project folder.');
  });
});
