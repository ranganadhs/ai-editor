import { beforeEach, describe, expect, it } from 'vitest';
import { DomFrameService, type DomFrameRequest, type ReplayBackend } from '../../src/render/domFrames';

class FakeBackend implements ReplayBackend {
  calls: DomFrameRequest[] = [];
  closed = false;
  /** Called for every capture; throw to fail it. */
  behave: (req: DomFrameRequest, n: number) => void = () => {};
  async capture(req: DomFrameRequest): Promise<Buffer> {
    this.calls.push(req);
    this.behave(req, this.calls.length);
    return Buffer.from(`frame:${req.session}:${req.srcMs}:${req.view.x}`);
  }
  async close() {
    this.closed = true;
  }
}

const view = { x: 0, y: 0, w: 640, h: 360 };
const req = (over: Partial<DomFrameRequest> = {}): DomFrameRequest => ({ session: 'a', srcMs: 1000, view, outW: 1280, outH: 720, ...over });
const probe = { view: { x: 0, y: 0, w: 1280, h: 720 }, outW: 1280, outH: 720 };

let backend: FakeBackend;
let logs: string[];
const make = (retries?: number) => new DomFrameService(backend, { retries, log: (l) => logs.push(l) });

beforeEach(() => {
  backend = new FakeBackend();
  logs = [];
});

describe('DomFrameService.preflight', () => {
  it('an empty plan makes no backend call', async () => {
    expect([...(await make().preflight(new Map(), probe))]).toEqual([]);
    expect(backend.calls).toHaveLength(0);
  });

  it('returns the sessions whose samples all succeed and excludes one with a failing sample', async () => {
    backend.behave = (r) => {
      if (r.session === 'bad' && r.srcMs === 2000) throw new Error('settle timeout');
    };
    const ok = await make(0).preflight(new Map([['good', [1000, 2000]], ['bad', [1000, 2000, 3000]]]), probe);
    expect([...ok]).toEqual(['good']);
    expect(logs.join('\n')).toMatch(/bad/);
  });

  it('captures every sample with the probe view and size', async () => {
    await make().preflight(new Map([['a', [10, 20]]]), probe);
    expect(backend.calls).toEqual([
      { session: 'a', srcMs: 10, ...probe },
      { session: 'a', srcMs: 20, ...probe },
    ]);
  });
});

describe('DomFrameService.frame', () => {
  it('reuses the previous capture for an identical request', async () => {
    const svc = make();
    const a = await svc.frame(req());
    const b = await svc.frame(req());
    expect(b).toBe(a);
    expect(backend.calls).toHaveLength(1);
  });

  it('a different srcMs or view captures again', async () => {
    const svc = make();
    await svc.frame(req());
    await svc.frame(req({ srcMs: 1033 }));
    await svc.frame(req({ srcMs: 1033, view: { ...view, x: 10 } }));
    expect(backend.calls).toHaveLength(3);
  });

  it('a failing capture is retried and then succeeds', async () => {
    backend.behave = (_r, n) => {
      if (n < 3) throw new Error('flaky');
    };
    const buf = await make(2).frame(req());
    expect(buf).not.toBeNull();
    expect(backend.calls).toHaveLength(3);
  });

  it('a capture that keeps failing returns null and does not throw', async () => {
    backend.behave = () => {
      throw new Error('broken');
    };
    expect(await make(2).frame(req())).toBeNull();
    expect(backend.calls).toHaveLength(3);
  });

  it('the failure is logged once per session', async () => {
    backend.behave = () => {
      throw new Error('broken');
    };
    const svc = make(0);
    await svc.frame(req());
    await svc.frame(req({ srcMs: 2000 }));
    await svc.frame(req({ session: 'b' }));
    expect(logs.filter((l) => l.includes('session a'))).toHaveLength(1);
    expect(logs.filter((l) => l.includes('session b'))).toHaveLength(1);
  });

  it('a failed request is not cached as a success', async () => {
    let fail = true;
    backend.behave = () => {
      if (fail) throw new Error('once');
    };
    const svc = make(0);
    expect(await svc.frame(req())).toBeNull();
    fail = false;
    expect(await svc.frame(req())).not.toBeNull();
  });
});

describe('DomFrameService.stats', () => {
  it('counts requested, served from the replay, and fallen back frames (reused frames count as served)', async () => {
    const svc = make(0);
    await svc.frame(req());
    await svc.frame(req()); // reused
    backend.behave = () => {
      throw new Error('x');
    };
    await svc.frame(req({ srcMs: 5000 }));
    expect(svc.stats).toEqual({ requested: 3, served: 2, fellBack: 1 });
  });
});

describe('DomFrameService.close', () => {
  it('closes the backend', async () => {
    await make().close();
    expect(backend.closed).toBe(true);
  });
});
