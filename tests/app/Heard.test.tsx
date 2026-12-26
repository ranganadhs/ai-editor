// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ProjectCard, TranscriptReview } from '../../src/app/api';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { Heard } from '../../src/app/renderer/screens/Heard';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const ROOT = '/p/a';
const w = (index: number, text: string, confidence = 0.95, unsure = false) => ({ index, text, confidence, unsure });
const base = (): TranscriptReview => ({
  lines: [
    { id: 0, startMs: 0, endMs: 5000, words: [w(0, 'Add'), w(1, 'a'), w(2, 'costumer', 0.38, true), w(3, 'now.')] },
    { id: 1, startMs: 11_000, endMs: 15_000, words: [w(4, 'click'), w(5, 'bottom', 0.44, true), w(6, 'costumer', 0.4, true)] },
  ],
  groups: [
    { key: 'costumer', text: 'costumer', count: 2, minConfidence: 0.38, indexes: [2, 6], suggestions: [{ text: 'customer', source: 'screen' }, { text: 'costume', source: 'transcript' }] },
    { key: 'bottom', text: 'bottom', count: 1, minConfidence: 0.44, indexes: [5], suggestions: [{ text: 'button', source: 'glossary' }] },
  ],
  unsureCount: 3,
  threshold: 0.55,
  glossary: [{ term: 'Acme Dashboard' }],
});
const clean = (): TranscriptReview => ({ ...base(), groups: [], unsureCount: 0, lines: base().lines.map((l) => ({ ...l, words: l.words.map((x) => ({ ...x, unsure: false })) })) });
const card: ProjectCard = { id: 'a', root: ROOT, name: 'Add a customer', createdAt: '2026-12-26T00:00:00Z', srcDurationMs: 222_000, status: 'transcript-review', job: null, flagged: 3 };

function setup(over: Record<string, object> = {}, review: TranscriptReview = base()) {
  const onNavigate = vi.fn();
  const api = fakeApi({
    transcript: { get: async () => review, audioUrl: async () => 'file:///p/a/raw/mic.wav', ...over.transcript },
    projects: { list: async () => [card] },
    jobs: { rewriteAgain: async () => {}, ...over.jobs },
  } as never);
  render(
    <ApiProvider api={api}>
      <Heard root={ROOT} onNavigate={onNavigate} />
    </ApiProvider>,
  );
  return { onNavigate };
}
const word = (text: string, nth = 0) => screen.getAllByText(text, { selector: '[data-word]' })[nth];

describe('Heard', () => {
  it('shows the lines with their times, unsure words marked, and the doubt banner', async () => {
    setup();
    await screen.findByText('Add');
    expect(screen.getByText('0:11')).toBeTruthy();
    expect(word('costumer').getAttribute('data-unsure')).toBe('true');
    expect(word('Add').getAttribute('data-unsure')).toBe('false');
    expect(screen.getByText(/3 words we’re not sure we heard right/)).toBeTruthy();
  });

  it('with nothing in doubt it says so', async () => {
    setup({}, clean());
    await screen.findByText(/Nothing looks doubtful/);
  });

  it('Next unsure word walks the doubtful words in order and wraps', async () => {
    setup();
    await screen.findByText('Add');
    const next = screen.getByRole('button', { name: /Next unsure word/ });
    fireEvent.click(next);
    expect(word('costumer', 0).getAttribute('data-active')).toBe('true');
    fireEvent.click(next);
    expect(word('bottom').getAttribute('data-active')).toBe('true');
    fireEvent.click(next);
    expect(word('costumer', 1).getAttribute('data-active')).toBe('true');
    fireEvent.click(next);
    expect(word('costumer', 0).getAttribute('data-active')).toBe('true');
  });

  it('clicking an unsure word opens the fix box with suggestions, screen ones marked, and "fix all similar" ticked', async () => {
    setup();
    fireEvent.click(await screen.findByText('Add').then(() => word('costumer', 0)));
    const box = await screen.findByRole('dialog');
    expect((within(box).getByLabelText('Fix this word') as HTMLInputElement).value).toBe('costumer');
    expect(within(box).getByText(/was “costumer”/)).toBeTruthy();
    expect(within(box).getByRole('button', { name: /customer/ }).getAttribute('data-source')).toBe('screen');
    expect(within(box).getByRole('button', { name: /costume/ }).getAttribute('data-source')).toBe('transcript');
    expect((within(box).getByLabelText(/Fix all 2 similar words/) as HTMLInputElement).checked).toBe(true);
  });

  it('Apply sends the fix and redraws from the answer', async () => {
    const fixWord = vi.fn(async () => ({ ...base(), groups: [base().groups[1]], unsureCount: 1, lines: [{ ...base().lines[0], words: [w(0, 'Add'), w(1, 'a'), w(2, 'customer'), w(3, 'now.')] }, base().lines[1]] }));
    setup({ transcript: { fixWord } });
    fireEvent.click(await screen.findByText('Add').then(() => word('costumer', 0)));
    const box = await screen.findByRole('dialog');
    fireEvent.click(within(box).getByRole('button', { name: /customer/ })); // a chip fills the input
    fireEvent.click(within(box).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(fixWord).toHaveBeenCalledWith(ROOT, 2, 'customer', true));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText('customer', { selector: '[data-word]' })).toBeTruthy();
    expect(screen.getByText(/1 words we’re not sure|1 word we’re not sure/)).toBeTruthy();
  });

  it('Cancel and Escape close the box without a call; a failed fix shows its reason inside the box (Review Focus 2)', async () => {
    const fixWord = vi.fn(async () => {
      throw new Error('This project is busy. Wait for it to finish or cancel it.');
    });
    setup({ transcript: { fixWord } });
    fireEvent.click(await screen.findByText('Add').then(() => word('bottom')));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(word('bottom'));
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fixWord).not.toHaveBeenCalled();
    fireEvent.click(word('bottom'));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Apply' }));
    await within(await screen.findByRole('dialog')).findByText(/This project is busy/);
  });

  it('the side list shows each doubtful word with how sure we were, and its Fix button opens the box', async () => {
    setup();
    await screen.findByText('Add');
    const panel = screen.getByRole('complementary');
    expect(within(panel).getByText('costumer ×2')).toBeTruthy();
    expect(within(panel).getByText('38% sure')).toBeTruthy();
    fireEvent.click(within(panel).getAllByRole('button', { name: 'Fix' })[1]);
    expect((within(await screen.findByRole('dialog')).getByLabelText('Fix this word') as HTMLInputElement).value).toBe('bottom');
  });

  it('glossary words can be added and removed', async () => {
    const addTerm = vi.fn(async () => [{ term: 'Acme Dashboard' }, { term: 'Customers' }]);
    const removeTerm = vi.fn(async () => []);
    setup({ transcript: { addTerm, removeTerm } });
    await screen.findByText('Acme Dashboard');
    fireEvent.click(screen.getByRole('button', { name: '+ Add' }));
    const input = screen.getByLabelText('New word');
    fireEvent.change(input, { target: { value: ' Customers ' } });
    fireEvent.submit(input.closest('form')!);
    await waitFor(() => expect(addTerm).toHaveBeenCalledWith(ROOT, { term: 'Customers' }));
    await screen.findByText('Customers');
    fireEvent.click(screen.getByRole('button', { name: 'Remove Acme Dashboard' }));
    await waitFor(() => expect(removeTerm).toHaveBeenCalledWith(ROOT, 'Acme Dashboard'));
  });

  it('plain-text mode edits a whole line and saves it', async () => {
    const setLineText = vi.fn(async () => base());
    setup({ transcript: { setLineText } });
    await screen.findByText('Add');
    fireEvent.click(screen.getByRole('button', { name: 'Edit as plain text' }));
    const box = screen.getAllByRole('textbox', { name: /Line/ })[0] as HTMLTextAreaElement;
    expect(box.value).toBe('Add a costumer now.');
    fireEvent.change(box, { target: { value: 'Add a customer now.' } });
    fireEvent.click(screen.getAllByRole('button', { name: 'Save line' })[0]);
    await waitFor(() => expect(setLineText).toHaveBeenCalledWith(ROOT, 0, 'Add a customer now.'));
  });

  it('the play button on a line plays the original audio between its start and end', async () => {
    const set: number[] = [];
    Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { configurable: true, get: () => 0, set: (v: number) => void set.push(v) });
    const play = vi.fn(async () => {});
    HTMLMediaElement.prototype.play = play as never;
    HTMLMediaElement.prototype.pause = vi.fn() as never;
    setup();
    await screen.findByText('Add');
    await waitFor(() => expect(document.querySelector('audio')?.getAttribute('src')).toBe('file:///p/a/raw/mic.wav'));
    fireEvent.click(screen.getAllByRole('button', { name: /Play line/ })[1]);
    expect(set).toContain(11);
    expect(play).toHaveBeenCalled();
  });

  it('"Looks right" starts the script and opens the processing screen', async () => {
    const rewriteAgain = vi.fn(async () => {});
    const { onNavigate } = setup({ jobs: { rewriteAgain } });
    fireEvent.click(await screen.findByRole('button', { name: /Looks right/ }));
    await waitFor(() => expect(rewriteAgain).toHaveBeenCalledWith(ROOT));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: ROOT, kind: 'process' });
  });

  it('the Narration tab opens the script review', async () => {
    const { onNavigate } = setup();
    fireEvent.click(await screen.findByRole('button', { name: /Narration/ }));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'review', root: ROOT, tab: 'script' });
  });

  it('a failing load shows the error with Retry', async () => {
    setup({ transcript: { get: async () => { throw new Error('transcript missing'); } } });
    await screen.findByText('transcript missing');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
