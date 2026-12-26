// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JobEvent, ProjectCard } from '../../src/app/api';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { Home } from '../../src/app/renderer/screens/Home';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const card = (id: string, over: Partial<ProjectCard> = {}): ProjectCard => ({
  id, root: `/p/${id}`, name: id, createdAt: new Date().toISOString(), srcDurationMs: 222_000, status: 'ready', job: null, flagged: null, ...over,
});
const show = (api: ReturnType<typeof fakeApi>, onNavigate = vi.fn()) => {
  render(
    <ApiProvider api={api}>
      <Home onNavigate={onNavigate} />
    </ApiProvider>,
  );
  return onNavigate;
};

describe('Home', () => {
  it('shows each project with its length and a status chip', async () => {
    show(fakeApi({
      projects: {
        list: async () => [
          card('Create an invoice'),
          card('Invite a teammate', { job: { root: '/p/x', kind: 'make', stage: 'zoom', fraction: null, state: 'running' } }),
        ],
      },
    }));
    await screen.findByText('Create an invoice');
    expect(screen.getAllByText('3:42', { exact: false }).length).toBe(2);
    expect(screen.getByText('Ready')).toBeTruthy();
    expect(screen.getByText('Processing 5/6')).toBeTruthy();
  });

  it('puts the first project that waits for review in a hero with a button to the right screen', async () => {
    const onNavigate = show(fakeApi({
      projects: { list: async () => [card('ready one'), card('Add a customer', { status: 'script-review', flagged: 2 }), card('later', { status: 'transcript-review', flagged: 7 })] },
    }));
    await screen.findAllByText('Needs your review');
    expect(screen.getByText(/2 lines flagged for a look/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Review script' }));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'review', root: '/p/Add a customer', tab: 'script' });
  });

  it('a transcript waiting for review says how many words are in doubt', async () => {
    const onNavigate = show(fakeApi({ projects: { list: async () => [card('t', { status: 'transcript-review', flagged: 7 })] } }));
    await screen.findByText(/7 words we're not sure about/);
    fireEvent.click(screen.getByRole('button', { name: 'Check transcript' }));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'review', root: '/p/t', tab: 'heard' });
  });

  it('an empty list says so and offers a new recording', async () => {
    const onNavigate = show(fakeApi({ projects: { list: async () => [] } }));
    await screen.findByText('No projects yet');
    fireEvent.click(screen.getAllByRole('button', { name: 'New recording' })[0]);
    expect(onNavigate).toHaveBeenCalledWith({ name: 'record' });
  });

  it('a failing list shows the error and Retry loads again', async () => {
    let fail = true;
    show(fakeApi({ projects: { list: async () => { if (fail) throw new Error('disk gone'); return [card('ok')]; } } }));
    await screen.findByText('disk gone');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('ok');
  });

  it('a recorded project can be processed from its card', async () => {
    const process = vi.fn(async () => {});
    const onNavigate = show(fakeApi({ projects: { list: async () => [card('raw', { status: 'recorded' })] }, jobs: { process } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Process' }));
    await waitFor(() => expect(process).toHaveBeenCalledWith('/p/raw'));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: '/p/raw', kind: 'process' });
  });

  it('an action that fails shows its message instead of failing silently', async () => {
    const process = vi.fn(async () => { throw new Error('another job is running'); });
    const onNavigate = show(fakeApi({ projects: { list: async () => [card('raw', { status: 'recorded' })] }, jobs: { process } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Process' }));
    await screen.findByText(/another job is running/);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('an approved project with no clip yet opens the export screen, where the clip can be made', async () => {
    const onNavigate = show(fakeApi({ projects: { list: async () => [card('ap', { status: 'approved' })] } }));
    fireEvent.click(await screen.findByText('ap'));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'export', root: '/p/ap' });
    expect(screen.getByText('Ready to make')).toBeTruthy();
  });

  it('an interrupted recording offers Recover, then reloads the list', async () => {
    const recover = vi.fn(async () => {});
    let status: ProjectCard['status'] = 'needs-recovery';
    show(fakeApi({ projects: { list: async () => [card('crashed', { status })], recover } }));
    fireEvent.click(await screen.findByRole('button', { name: 'Recover' }));
    status = 'recorded';
    await waitFor(() => expect(recover).toHaveBeenCalledWith('/p/crashed'));
    await screen.findByRole('button', { name: 'Process' });
  });

  it("a project that cannot be opened says so and offers Reveal instead of navigating (Review Focus 1)", async () => {
    const reveal = vi.fn(async () => {});
    const onNavigate = show(fakeApi({ projects: { list: async () => [card('bad', { status: 'incomplete' })], reveal } }));
    await screen.findByText("Can't be opened");
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(reveal).toHaveBeenCalledWith('/p/bad');
    fireEvent.click(screen.getByText('bad'));
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('a finished job reloads the list', async () => {
    let handler: (e: JobEvent) => void = () => {};
    const list = vi.fn(async () => [card('a')]);
    show(fakeApi({ projects: { list }, jobs: { onEvent: (cb: (e: JobEvent) => void) => ((handler = cb), () => {}) } }));
    await screen.findByText('a');
    handler({ type: 'done', ran: [], root: '/p/a', jobKind: 'process' });
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });
});
