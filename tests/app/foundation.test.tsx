// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import type { ProjectCard } from '../../src/app/api';
import { routeForProject, stepFor } from '../../src/app/renderer/router';
import { formatDuration } from '../../src/app/renderer/format';
import { useAsync } from '../../src/app/renderer/hooks/useAsync';
import { Header } from '../../src/app/renderer/components/Header';
import { ErrorBoundary } from '../../src/app/renderer/components/ErrorBoundary';
import { StateView } from '../../src/app/renderer/components/StateView';
import { Sidebar } from '../../src/app/renderer/components/Sidebar';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const card = (over: Partial<ProjectCard> = {}): ProjectCard => ({
  id: 'p', root: '/p', name: 'P', createdAt: '2026-12-26T00:00:00Z', srcDurationMs: 1000, status: 'ready', job: null, flagged: null, ...over,
});

describe('router', () => {
  it.each([
    ['transcript-review', { name: 'review', root: '/p', tab: 'heard' }],
    ['script-review', { name: 'review', root: '/p', tab: 'script' }],
    ['ready', { name: 'export', root: '/p' }],
    ['approved', { name: 'export', root: '/p' }],
    ['recorded', { name: 'home' }],
    ['needs-recovery', { name: 'home' }],
    ['incomplete', { name: 'home' }],
  ] as const)('%s opens %j', (status, route) => {
    expect(routeForProject(card({ status }))).toEqual(route);
  });

  it('a project with a running job opens its job screen, whatever its status', () => {
    const job = { root: '/p', kind: 'make', stage: 'voice', fraction: 0.2, state: 'running' } as const;
    expect(routeForProject(card({ status: 'script-review', job }))).toEqual({ name: 'job', root: '/p', kind: 'make' });
  });

  it('maps routes to the 4 steps', () => {
    expect(stepFor({ name: 'home' })).toBe(1);
    expect(stepFor({ name: 'record' })).toBe(1);
    expect(stepFor({ name: 'job', root: '/p', kind: 'process' })).toBe(2);
    expect(stepFor({ name: 'job', root: '/p', kind: 'make' })).toBe(4);
    expect(stepFor({ name: 'review', root: '/p', tab: 'heard' })).toBe(3);
    expect(stepFor({ name: 'export', root: '/p' })).toBe(4);
  });
});

describe('formatDuration', () => {
  it.each([[222000, '3:42'], [0, '0:00'], [59999, '1:00'], [65000, '1:05'], [3_725_000, '62:05']])('%i -> %s', (ms, out) => {
    expect(formatDuration(ms)).toBe(out);
  });
});

describe('useAsync', () => {
  it('goes loading -> ready, and error -> retry -> ready', async () => {
    let fail = true;
    const fn = vi.fn(async () => {
      if (fail) throw new Error('nope');
      return 42;
    });
    const { result } = renderHook(() => useAsync(fn, []));
    expect(result.current.state).toBe('loading');
    await waitFor(() => expect(result.current.state).toBe('error'));
    if (result.current.state !== 'error') throw new Error('unreachable');
    expect(result.current.message).toBe('nope');
    fail = false;
    result.current.retry();
    await waitFor(() => expect(result.current).toMatchObject({ state: 'ready', data: 42 }));
  });
});

describe('StateView', () => {
  it('shows loading, error with a working Retry, empty with its action, and data', () => {
    const retry = vi.fn();
    const { rerender } = render(<StateView state={{ state: 'loading' }}>{() => <p>data</p>}</StateView>);
    expect(screen.getByText('Loading…')).toBeTruthy();
    rerender(<StateView state={{ state: 'error', message: 'boom', retry }}>{() => <p>data</p>}</StateView>);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByText('boom')).toBeTruthy();
    expect(retry).toHaveBeenCalled();
    rerender(
      <StateView state={{ state: 'ready', data: [], reload: () => {} }} isEmpty={(d) => d.length === 0} empty={<p>Nothing here</p>}>
        {() => <p>data</p>}
      </StateView>,
    );
    expect(screen.getByText('Nothing here')).toBeTruthy();
    rerender(<StateView state={{ state: 'ready', data: [1], reload: () => {} }}>{(d) => <p>{`got ${d.length}`}</p>}</StateView>);
    expect(screen.getByText('got 1')).toBeTruthy();
  });
});

describe('Header', () => {
  it('marks steps before the current one done, the current active, the rest upcoming', () => {
    render(<Header title="Add a customer" subtitle="Transcript ready for review" step={3} onBack={() => {}} />);
    const state = (name: string) => screen.getByText(name).closest('[data-step]')?.getAttribute('data-state');
    expect([state('Record'), state('Process'), state('Review'), state('Export')]).toEqual(['done', 'done', 'active', 'upcoming']);
    expect(screen.getByText('Add a customer')).toBeTruthy();
  });
});

describe('ErrorBoundary', () => {
  it('shows the thrown message instead of a blank screen', () => {
    const Bomb = () => {
      throw new Error('kaboom');
    };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>,
    );
    expect(screen.getByText('kaboom')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});

describe('Sidebar', () => {
  it('enables Models, disables Settings, and shows the engine idle until a job runs', async () => {
    const api = fakeApi({ jobs: { current: async () => null } });
    render(
      <ApiProvider api={api}>
        <Sidebar route="home" onHome={() => {}} onModels={() => {}} />
      </ApiProvider>,
    );
    expect((screen.getByRole('button', { name: /Models/ }) as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByRole('button', { name: /Settings/ }) as HTMLButtonElement).disabled).toBe(true);
    await waitFor(() => expect(screen.getByText('Engine idle')).toBeTruthy());
  });

  it('says what the engine is doing while a job runs', async () => {
    const api = fakeApi({ jobs: { current: async () => ({ root: '/p', kind: 'process', stage: 'transcribe', fraction: 0.5, state: 'running' }) } });
    render(
      <ApiProvider api={api}>
        <Sidebar route="home" onHome={() => {}} onModels={() => {}} />
      </ApiProvider>,
    );
    await waitFor(() => expect(screen.getByText('Engine working')).toBeTruthy());
  });
});
