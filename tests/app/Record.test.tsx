// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { RecorderStatus } from '../../src/app/api';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { Record } from '../../src/app/renderer/screens/Record';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const idle: RecorderStatus = { running: false, elapsedMs: 0, counts: { clicks: 0, typing: 0, pages: 0 }, viewport: { width: 1132, height: 724 }, recent: [], notice: null };
const running = (over: Partial<RecorderStatus> = {}): RecorderStatus => ({ ...idle, running: true, elapsedMs: 42_000, counts: { clicks: 4, typing: 1, pages: 1 }, recent: [{ t: 38_000, text: 'Clicked "Add customer"' }, { t: 12_000, text: 'Opened /customers' }], ...over });

function setup(api: Partial<Parameters<typeof fakeApi>[0]> = {}) {
  const onNavigate = vi.fn();
  const setViewBounds = vi.fn(async () => {});
  const full = fakeApi({ record: { status: async () => idle, setViewBounds, ...(api.record ?? {}) }, jobs: { process: async () => {}, ...(api.jobs ?? {}) } } as never);
  const view = render(
    <ApiProvider api={full}>
      <Record onNavigate={onNavigate} pollMs={10} />
    </ApiProvider>,
  );
  return { onNavigate, setViewBounds, view };
}

describe('Record', () => {
  it('puts the recording browser on screen when shown and hides it when left', async () => {
    const { setViewBounds, view } = setup();
    await waitFor(() => expect(setViewBounds).toHaveBeenCalledWith(expect.objectContaining({ x: expect.any(Number), width: expect.any(Number) })));
    view.unmount();
    expect(setViewBounds).toHaveBeenLastCalledWith(null);
  });

  it('starts with the trimmed name and address and shows the running timer, counts and moments', async () => {
    const start = vi.fn(async () => ({ root: '/p/r', loadError: null }));
    let state = idle;
    setup({ record: { start, status: async () => state } });
    fireEvent.change(await screen.findByLabelText('Project name'), { target: { value: '  Add a customer ' } });
    fireEvent.change(screen.getByLabelText('Address'), { target: { value: ' app.example.com ' } });
    state = running();
    fireEvent.click(screen.getByRole('button', { name: 'Start recording' }));
    await waitFor(() => expect(start).toHaveBeenCalledWith({ name: 'Add a customer', url: 'app.example.com' }));
    await screen.findByText('00:42');
    expect(screen.getByText('Clicks').previousElementSibling?.textContent).toBe('4');
    expect(screen.getByText('Typing').previousElementSibling?.textContent).toBe('1');
    expect(screen.getByText('Clicked "Add customer"')).toBeTruthy();
    expect(screen.getByText('Opened /customers')).toBeTruthy();
  });

  it('shows the microphone message with the way to fix it and stays usable (Review Focus 3)', async () => {
    const msg = 'Microphone access is turned off. Open System Settings → Privacy & Security → Microphone, switch AI Editor on, then restart the app.';
    setup({ record: { start: async () => { throw new Error(msg); } } });
    fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
    expect(await screen.findByText(/System Settings/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Start recording' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows a load error as a notice while recording continues', async () => {
    let state = idle;
    setup({ record: { start: async () => ((state = running()), { root: '/p/r', loadError: 'Could not load https://nope.test: ERR_NAME_NOT_RESOLVED' }), status: async () => state } });
    fireEvent.click(await screen.findByRole('button', { name: 'Start recording' }));
    expect(await screen.findByText(/ERR_NAME_NOT_RESOLVED/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Stop & create clip/ })).toBeTruthy();
  });

  it('resumes the running view when the screen is opened while recording', async () => {
    setup({ record: { status: async () => running() } });
    await screen.findByText('00:42');
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
  });

  it('Stop & create clip stops, starts processing and opens the job screen', async () => {
    const stop = vi.fn(async () => ({ root: '/p/r', srcDurationMs: 42_000, warnings: [] }));
    const process = vi.fn(async () => {});
    const { onNavigate } = setup({ record: { status: async () => running(), stop }, jobs: { process } });
    fireEvent.click(await screen.findByRole('button', { name: /Stop & create clip/ }));
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: '/p/r', kind: 'process' }));
    expect(stop).toHaveBeenCalled();
    expect(process).toHaveBeenCalledWith('/p/r');
  });

  it('while the recording is being saved the screen keeps saying so, instead of flipping back to the setup form', async () => {
    let state = running();
    let finish!: (v: { root: string; srcDurationMs: number; warnings: string[] }) => void;
    const stop = vi.fn(() => new Promise<{ root: string; srcDurationMs: number; warnings: string[] }>((r) => (finish = r)));
    const { onNavigate } = setup({ record: { status: async () => state, stop }, jobs: { process: async () => {} } });
    fireEvent.click(await screen.findByRole('button', { name: /Stop & create clip/ }));
    await screen.findByText('Saving your recording…');
    state = idle; // the recorder is no longer running, but the video is still being assembled
    await new Promise((r) => setTimeout(r, 40));
    expect(screen.queryByRole('button', { name: 'Start recording' })).toBeNull();
    expect(screen.getByText('Saving your recording…')).toBeTruthy();
    finish({ root: '/p/r', srcDurationMs: 42_000, warnings: [] });
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: '/p/r', kind: 'process' }));
  });

  it('if saving fails the setup form comes back with the reason', async () => {
    let state = running();
    setup({ record: { status: async () => state, stop: async () => { state = idle; throw new Error('disk full'); } } });
    fireEvent.click(await screen.findByRole('button', { name: /Stop & create clip/ }));
    await screen.findByText(/disk full/);
    expect(await screen.findByRole('button', { name: 'Start recording' })).toBeTruthy();
  });

  it('a failing stop shows its message and stays on the screen', async () => {
    const { onNavigate } = setup({ record: { status: async () => running(), stop: async () => { throw new Error('disk full'); } } });
    fireEvent.click(await screen.findByRole('button', { name: /Stop & create clip/ }));
    await screen.findByText(/disk full/);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('Discard asks first; cancelling the question does nothing, confirming discards and goes home', async () => {
    const discard = vi.fn(async () => {});
    const confirm = vi.spyOn(window, 'confirm');
    const { onNavigate } = setup({ record: { status: async () => running(), discard } });
    confirm.mockReturnValueOnce(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Discard recording' }));
    expect(discard).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Discard recording' }));
    await waitFor(() => expect(discard).toHaveBeenCalled());
    expect(confirm).toHaveBeenCalledWith('Discard this recording?');
    expect(onNavigate).toHaveBeenCalledWith({ name: 'home' });
  });

  it('shows the latest browser notice (for example the Google sign-in hint)', async () => {
    setup({ record: { status: async () => running({ notice: 'Google sign-in does not work in embedded browsers.' }) } });
    expect(await screen.findByText(/Google sign-in does not work/)).toBeTruthy();
  });

  it('the address bar buttons call the browser controls', async () => {
    const go = vi.fn(async () => {});
    const back = vi.fn(async () => {});
    setup({ record: { go, back } });
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }));
    expect(back).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Page address'), { target: { value: 'x.test' } });
    fireEvent.submit(screen.getByLabelText('Page address').closest('form')!);
    await waitFor(() => expect(go).toHaveBeenCalledWith('x.test'));
  });
});
