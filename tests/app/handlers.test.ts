import { describe, expect, it } from 'vitest';
import { EVENT_METHOD, METHODS } from '../../src/app/api';
import { buildHandlers } from '../../src/app/handlers';

describe('buildHandlers', () => {
  it('answers every request method, and not the event subscription', () => {
    const h = buildHandlers({ service: {} as never, record: {} as never, reveal: () => {} });
    expect(Object.keys(h).sort()).toEqual(METHODS.filter((m) => m !== EVENT_METHOD).sort());
  });

  it('routes a call to the right object', async () => {
    const seen: string[] = [];
    const h = buildHandlers({
      service: { jobs: { cancel: async (r: string) => (seen.push(`cancel:${r}`), true) } } as never,
      record: { go: async (u: string) => void seen.push(`go:${u}`) } as never,
      reveal: (p) => void seen.push(`reveal:${p}`),
    });
    await h['jobs.cancel']('/p');
    await h['record.go']('x.test');
    await h['projects.reveal']('/q');
    expect(seen).toEqual(['cancel:/p', 'go:x.test', 'reveal:/q']);
  });
});
