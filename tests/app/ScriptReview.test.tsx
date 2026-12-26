// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectCard, ScriptReview as Review, TranscriptReview } from '../../src/app/api';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { ScriptReview } from '../../src/app/renderer/screens/ScriptReview';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const ROOT = '/p/a';
const beat = (id: number, text: string, raw: string, over: Record<string, unknown> = {}) => ({ id, text, srcStart: id * 11_000, srcEnd: id * 11_000 + 3000, source: 'llm' as const, flags: [] as string[], raw, ...over });
const base = (): Review => ({
  status: 'draft',
  beats: [
    beat(0, 'Today I’ll show you how to add a customer.', 'So, um, today I will show you how to add a customer'),
    beat(1, 'Click Save to create the customer on the Pro plan.', 'and um we click save', { flags: ['unsupported: Pro'] }),
  ],
  dropped: [{ id: 2, raw: 'and then delete the old duplicate record', srcStart: 30_000, srcEnd: 33_000 }],
  warnings: [],
  summary: { lines: 2, seconds: 58 },
});
const glossaryReview = { lines: [], groups: [], unsureCount: 0, threshold: 0.55, glossary: [{ term: 'SQL', spoken: 'sequel' }, { term: 'Acme' }] } as TranscriptReview;
const card: ProjectCard = { id: 'a', root: ROOT, name: 'Add a customer', createdAt: '2026-12-26T00:00:00Z', srcDurationMs: 222_000, status: 'script-review', job: null, flagged: 2 };
const voices = [{ id: 'af_sarah', name: 'Sarah', description: 'Calm and clear · US English' }, { id: 'am_adam', name: 'Adam', description: 'Deep and relaxed · US English' }];

function setup(over: Record<string, object> = {}, review: Review = base()) {
  const onNavigate = vi.fn();
  const api = fakeApi({
    script: { get: async () => review, ...over.script },
    settings: { get: async () => ({}), voices: async () => voices, set: async (_r: string, p: object) => p, voiceSample: async () => 'file:///tmp/s.wav', ...over.settings },
    transcript: { get: async () => glossaryReview, addTerm: async () => [], removeTerm: async () => [], ...over.transcript },
    jobs: { rewriteAgain: async () => {}, makeClip: async () => {}, ...over.jobs },
    projects: { list: async () => [card] },
  } as never);
  render(
    <ApiProvider api={api}>
      <ScriptReview root={ROOT} onNavigate={onNavigate} />
    </ApiProvider>,
  );
  return { onNavigate };
}

describe('ScriptReview', () => {
  it('shows what was said beside the narration, fillers in amber, flagged rows marked', async () => {
    setup();
    await screen.findByText('Today I’ll show you how to add a customer.');
    expect(screen.getAllByText('um', { selector: '[data-filler]' })[0].getAttribute('data-filler')).toBe('true');
    const row = screen.getByText(/Click Save to create/).closest('[data-row]')!;
    expect(row.getAttribute('data-flagged')).toBe('true');
    expect(within(row as HTMLElement).getByText(/“Pro” wasn’t said or clicked/)).toBeTruthy();
    expect(screen.getByText('0:11')).toBeTruthy();
  });

  it('counts what needs a look (flagged lines plus left-out lines) and offers shortcuts', async () => {
    setup();
    expect(await screen.findByText('2 things need a look before we record the voice')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Go to line 2' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Go to dropped line' })).toBeTruthy();
  });

  it('with nothing to check, says it is ready', async () => {
    setup({}, { ...base(), beats: [base().beats[0]], dropped: [] });
    await screen.findByText('Nothing needs a look. Read it through, then approve.');
  });

  it('click a narration line to edit it; Enter saves, Escape cancels', async () => {
    const editBeat = vi.fn(async () => ({ ...base(), beats: [{ ...base().beats[0], text: 'Add a customer.' }, base().beats[1]] }));
    setup({ script: { editBeat } });
    fireEvent.click(await screen.findByText('Today I’ll show you how to add a customer.'));
    const box = screen.getByRole('textbox', { name: 'Narration line 1' });
    fireEvent.change(box, { target: { value: 'Add a customer.' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(editBeat).toHaveBeenCalledWith(ROOT, 0, 'Add a customer.'));
    await screen.findByText('Add a customer.');
    fireEvent.click(screen.getByText(/Click Save to create/));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Narration line 2' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Narration line 2' })).toBeNull();
    expect(editBeat).toHaveBeenCalledTimes(1);
  });

  it('a left-out line can be restored', async () => {
    const restore = vi.fn(async () => ({ ...base(), dropped: [] }));
    setup({ script: { restore } });
    expect(await screen.findByText(/Left out of the script/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Restore line' }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith(ROOT, 2));
    await waitFor(() => expect(screen.queryByText(/Left out of the script/)).toBeNull());
  });

  it('says so when the writing model could not be used', async () => {
    setup({}, { ...base(), beats: base().beats.map((b) => ({ ...b, source: 'fallback' as const })) });
    await screen.findByText(/could not be used, so this is a plain cleanup/);
  });

  it('an empty script is flagged and cannot be approved', async () => {
    setup({}, { ...base(), beats: [], dropped: [], summary: { lines: 0, seconds: 0 } });
    await screen.findByText('The script is empty');
    expect((screen.getByRole('button', { name: /Approve & make the clip/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('picks a voice and plays a sample', async () => {
    const set = vi.fn(async (_r: string, p: object) => p);
    const voiceSample = vi.fn(async () => 'file:///tmp/s.wav');
    HTMLMediaElement.prototype.play = vi.fn(async () => {}) as never;
    setup({ settings: { set, voiceSample } });
    const picker = await screen.findByLabelText('Narration voice');
    await waitFor(() => expect(within(picker).getAllByRole('option').length).toBe(2));
    fireEvent.change(picker, { target: { value: 'am_adam' } });
    await waitFor(() => expect(set).toHaveBeenCalledWith(ROOT, { voice: 'am_adam' }));
    fireEvent.click(screen.getByRole('button', { name: 'Hear a sample' }));
    await waitFor(() => expect(voiceSample).toHaveBeenCalledWith('am_adam'));
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
  });

  it('lists spoken forms and adds a new one', async () => {
    const addTerm = vi.fn(async () => glossaryReview.glossary);
    setup({ transcript: { addTerm } });
    expect(await screen.findByText('sequel')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    fireEvent.change(screen.getByLabelText('Word'), { target: { value: 'SaaS' } });
    fireEvent.change(screen.getByLabelText('Say it as'), { target: { value: 'sass' } });
    fireEvent.submit(screen.getByLabelText('Word').closest('form')!);
    await waitFor(() => expect(addTerm).toHaveBeenCalledWith(ROOT, { term: 'SaaS', spoken: 'sass' }));
  });

  it('Write it again warns first, then rewrites and opens the processing screen', async () => {
    const rewriteAgain = vi.fn(async () => {});
    const confirm = vi.spyOn(window, 'confirm');
    const { onNavigate } = setup({ jobs: { rewriteAgain } });
    confirm.mockReturnValueOnce(false);
    fireEvent.click(await screen.findByRole('button', { name: 'Write it again' }));
    expect(rewriteAgain).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole('button', { name: 'Write it again' }));
    await waitFor(() => expect(rewriteAgain).toHaveBeenCalledWith(ROOT));
    expect(confirm).toHaveBeenCalledWith('This replaces your edits to the script.');
    expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: ROOT, kind: 'process' });
  });

  it('Approve & make the clip approves, starts the job and opens the making screen', async () => {
    const approve = vi.fn(async () => {});
    const makeClip = vi.fn(async () => {});
    const { onNavigate } = setup({ script: { approve }, jobs: { makeClip } });
    fireEvent.click(await screen.findByRole('button', { name: /Approve & make the clip/ }));
    await waitFor(() => expect(makeClip).toHaveBeenCalledWith(ROOT));
    expect(approve).toHaveBeenCalledWith(ROOT);
    expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: ROOT, kind: 'make' });
  });

  it('says "1 line", not "1 lines"', async () => {
    setup({}, { ...base(), beats: [base().beats[0]], dropped: [], summary: { lines: 1, seconds: 4 } });
    await screen.findByText('1 line · about 4 seconds of narration');
  });

  it('shows the summary and a failing load with Retry; the first tab goes back to the transcript', async () => {
    const a = setup();
    await screen.findByText('2 lines · about 58 seconds of narration');
    fireEvent.click(screen.getByRole('button', { name: /What we heard/ }));
    expect(a.onNavigate).toHaveBeenCalledWith({ name: 'review', root: ROOT, tab: 'heard' });
    cleanup();
    setup({ script: { get: async () => { throw new Error('script missing'); } } });
    await screen.findByText('script missing');
  });
});
