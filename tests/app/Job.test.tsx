// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { JobEvent, JobInfo, ProjectCard, TranscriptReview } from '../../src/app/api';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { Job } from '../../src/app/renderer/screens/Job';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const ROOT = '/p/a';
const info = (over: Partial<JobInfo> = {}): JobInfo => ({ root: ROOT, kind: 'process', stage: null, fraction: null, state: 'running', ...over });
const card = (over: Partial<ProjectCard> = {}): ProjectCard => ({ id: 'a', root: ROOT, name: 'Add a customer', createdAt: '2026-12-26T00:00:00Z', srcDurationMs: 222_000, status: 'recorded', job: null, flagged: null, ...over });
const review = (words: [string, number?][]): TranscriptReview => ({
  lines: words.length ? [{ id: 0, startMs: 0, endMs: 3000, words: words.map(([text, c], index) => ({ index, text, confidence: c ?? 0.9, unsure: false })) }] : [],
  groups: [], unsureCount: 0, threshold: 0.55, glossary: [],
});

function setup(opts: { kind?: 'process' | 'make' | 'rerender'; current?: JobInfo | null; list?: ProjectCard[]; api?: Parameters<typeof fakeApi>[0] } = {}) {
  let emit: (e: JobEvent) => void = () => {};
  const onNavigate = vi.fn();
  const base = {
    jobs: { current: async () => (opts.current === undefined ? info() : opts.current), onEvent: (cb: (e: JobEvent) => void) => ((emit = cb), () => {}) },
    projects: { list: async () => opts.list ?? [card()] },
    transcript: { get: async () => review([['Hello', 0.9]]) },
    script: { get: async () => ({ status: 'approved', beats: [], dropped: [], warnings: [], summary: { lines: 0, seconds: 0 } }) },
  } as Record<string, object>;
  // merge per group so an override of one method keeps the others
  const over = (opts.api ?? {}) as Record<string, object>;
  const api = fakeApi(Object.fromEntries(Object.keys({ ...base, ...over }).map((g) => [g, { ...base[g], ...over[g] }])) as never);
  render(
    <ApiProvider api={api}>
      <Job root={ROOT} kind={opts.kind ?? 'process'} onNavigate={onNavigate} />
    </ApiProvider>,
  );
  const send = (e: Record<string, unknown>) => act(() => emit({ root: ROOT, jobKind: opts.kind ?? 'process', ...e } as JobEvent));
  return { onNavigate, send };
}
const stateOf = (title: string) => screen.getByText(title).closest('[data-state]')?.getAttribute('data-state');

describe('Job: processing', () => {
  it('shows the two steps and locks the third; cards follow the events', async () => {
    const { send } = setup();
    await screen.findByText('Transcribing your speech');
    expect(stateOf('Transcribing your speech')).toBe('waiting');
    expect(stateOf('After you approve the script')).toBe('locked');
    await send({ type: 'stage-start', stage: 'transcribe' });
    expect(stateOf('Transcribing your speech')).toBe('active');
    await send({ type: 'stage-progress', stage: 'transcribe', fraction: 0.53, detail: 'listening' });
    expect(screen.getByText('53%')).toBeTruthy();
    await send({ type: 'stage-done', stage: 'transcribe', ms: 10 });
    expect(stateOf('Transcribing your speech')).toBe('done');
  });

  it('ignores events from other projects', async () => {
    const { send } = setup();
    await screen.findByText('Transcribing your speech');
    await send({ type: 'stage-start', stage: 'transcribe', root: '/other' });
    expect(stateOf('Transcribing your speech')).toBe('waiting');
  });

  it('a stop for transcript review opens "Check what we heard"; a script stop opens the script', async () => {
    const a = setup();
    await screen.findByText('Transcribing your speech');
    await a.send({ type: 'stopped-for-review', kind: 'transcript', path: 'x' });
    await waitFor(() => expect(a.onNavigate).toHaveBeenCalledWith({ name: 'review', root: ROOT, tab: 'heard' }));
    cleanup();
    const b = setup();
    await screen.findByText('Transcribing your speech');
    await b.send({ type: 'stopped-for-review', kind: 'script', path: 'x' });
    await waitFor(() => expect(b.onNavigate).toHaveBeenCalledWith({ name: 'review', root: ROOT, tab: 'script' }));
  });

  it('says nothing was spoken and never opens a review (Review Focus 3)', async () => {
    const { onNavigate, send } = setup({ api: { transcript: { get: async () => review([]) } } });
    await screen.findByText('Transcribing your speech');
    await send({ type: 'stopped-for-review', kind: 'transcript', path: 'x' });
    await screen.findByText('Nothing was spoken in this recording');
    expect(onNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Record again' }));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'record' });
  });

  it('fills the right panel with what was heard once transcribing is done, fillers in amber', async () => {
    const { send } = setup({ api: { transcript: { get: async () => review([['So,'], ['um'], ['today']]) } } });
    await screen.findByText('Transcribing your speech');
    await send({ type: 'stage-done', stage: 'transcribe', ms: 1 });
    const filler = await screen.findByText('um');
    expect(filler.getAttribute('data-filler')).toBe('true');
    expect(screen.getByText('today').getAttribute('data-filler')).toBe('false');
  });
});

describe('Job: making the clip', () => {
  it('shows the four steps and ticks the narration list from the voice progress', async () => {
    const beats = [1, 2, 3].map((id) => ({ id, text: `Line number ${id}.`, srcStart: 0, srcEnd: 1, source: 'llm' as const, flags: [], raw: '' }));
    const { send } = setup({ kind: 'make', current: info({ kind: 'make' }), api: { script: { get: async () => ({ status: 'approved' as const, beats, dropped: [], warnings: [], summary: { lines: 3, seconds: 6 } }) } } });
    await screen.findByText('Voicing the narration');
    for (const t of ['Fitting video to the voice', 'Planning zoom moments', 'Rendering the video']) expect(screen.getByText(t)).toBeTruthy();
    await send({ type: 'stage-start', stage: 'voice' });
    await send({ type: 'stage-progress', stage: 'voice', fraction: 2 / 3, detail: 'line 2 of 3' });
    await waitFor(() => expect(screen.getByText('Line number 1.').closest('[data-state]')?.getAttribute('data-state')).toBe('done'));
    expect(screen.getByText('Line number 2.').closest('[data-state]')?.getAttribute('data-state')).toBe('active');
    expect(screen.getByText('Line number 3.').closest('[data-state]')?.getAttribute('data-state')).toBe('waiting');
  });

  it('a finished job opens the export screen', async () => {
    const { onNavigate, send } = setup({ kind: 'make', current: info({ kind: 'make' }) });
    await screen.findByText('Voicing the narration');
    await send({ type: 'done', ran: [] });
    expect(onNavigate).toHaveBeenCalledWith({ name: 'export', root: ROOT });
  });

  it('a re-render shows only the zoom and render steps', async () => {
    setup({ kind: 'rerender', current: info({ kind: 'rerender' }) });
    await screen.findByText('Planning zoom moments');
    expect(screen.queryByText('Voicing the narration')).toBeNull();
  });
});

describe('Job: failures, cancelling and restarts', () => {
  it('an error shows its message with Try again for the same kind of job, and a way back', async () => {
    const process = vi.fn(async () => {});
    const { onNavigate, send } = setup({ api: { jobs: { process } } });
    await screen.findByText('Transcribing your speech');
    await send({ type: 'error', stage: 'transcribe', message: 'whisper model missing' });
    await screen.findByText(/whisper model missing/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(process).toHaveBeenCalledWith(ROOT));
    await waitFor(() => expect(screen.queryByText(/whisper model missing/)).toBeNull());
    await send({ type: 'error', stage: 'transcribe', message: 'again' });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to projects' }));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'home' });
  });

  it('Try again after a failed rewrite writes the script again instead of listening again', async () => {
    const rewriteAgain = vi.fn(async () => {});
    const process = vi.fn(async () => {});
    const { send } = setup({ api: { jobs: { rewriteAgain, process } } });
    await screen.findByText('Transcribing your speech');
    await send({ type: 'error', stage: 'rewrite', message: 'Ollama is not installed.' });
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(rewriteAgain).toHaveBeenCalledWith(ROOT));
    expect(process).not.toHaveBeenCalled();
  });

  it('an error that happened before the screen opened is still shown (jobs.last)', async () => {
    const { onNavigate } = setup({ current: null, api: { jobs: { last: async () => ({ type: 'error', stage: 'voice', message: 'voice model files missing', root: ROOT, jobKind: 'make' }) } } });
    await screen.findByText(/voice model files missing/);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('Cancel asks the engine to stop, says Cancelling…, and goes home on the cancelled event', async () => {
    const cancel = vi.fn(async () => true);
    const { onNavigate, send } = setup({ api: { jobs: { cancel } } });
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(cancel).toHaveBeenCalledWith(ROOT));
    expect(screen.getByRole('button', { name: 'Cancelling…' })).toBeTruthy();
    await send({ type: 'cancelled' });
    expect(onNavigate).toHaveBeenCalledWith({ name: 'home' });
  });

  it('opened with no job running (app restarted), it opens the project where it really is (Review Focus 1)', async () => {
    const { onNavigate } = setup({ current: null, list: [card({ status: 'script-review' })] });
    await waitFor(() => expect(onNavigate).toHaveBeenCalledWith({ name: 'review', root: ROOT, tab: 'script' }));
  });

  it('with no job and nowhere to go, it says nothing is running instead of waiting forever', async () => {
    const { onNavigate } = setup({ current: null, list: [card({ status: 'recorded' })] });
    await screen.findByText('Nothing is running for this project');
    expect(onNavigate).not.toHaveBeenCalled();
  });
});
