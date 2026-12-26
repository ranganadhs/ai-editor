// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Preview, ProjectCard } from '../../src/app/api';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { Export } from '../../src/app/renderer/screens/Export';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const ROOT = '/p/a';
const preview = (over: Partial<Preview> = {}): Preview => ({
  durationMs: 10_000,
  lines: [{ id: 0, text: 'One', startMs: 0, endMs: 3000 }, { id: 1, text: 'Two', startMs: 3000, endMs: 7000 }],
  zooms: [{ t: 1000, scale: 2.4 }, { t: 5000, scale: 2.2 }],
  crossfades: [{ t: 8000, durationMs: 250 }],
  zoomStrength: 'balanced',
  sizeBytes: 18_400_000,
  resolution: { width: 1920, height: 1080 },
  fps: 30,
  ...over,
});
const card: ProjectCard = { id: 'a', root: ROOT, name: 'Add a customer', createdAt: '2026-12-26T00:00:00Z', srcDurationMs: 1, status: 'ready', job: null, flagged: null };

let seeks: number[];
let play: ReturnType<typeof vi.fn>;
let pause: ReturnType<typeof vi.fn>;
beforeEach(() => {
  seeks = [];
  play = vi.fn(async () => {});
  pause = vi.fn();
  Object.defineProperty(HTMLMediaElement.prototype, 'currentTime', { configurable: true, get: () => 0, set: (v: number) => void seeks.push(v) });
  HTMLMediaElement.prototype.play = play as never;
  HTMLMediaElement.prototype.pause = pause as never;
});

function setup(over: Record<string, object> = {}) {
  const onNavigate = vi.fn();
  const api = fakeApi({
    preview: { get: async () => preview(), ...over.preview },
    media: { finalUrl: async () => 'file:///p/a/out/final.mp4', export: async () => ({ cancelled: true as const }), ...over.media },
    settings: { set: async (_r: string, p: object) => p, ...over.settings },
    jobs: { rerender: async () => {}, makeClip: async () => {}, ...over.jobs },
    projects: { list: async () => [card], reveal: async () => {}, ...over.projects },
  } as never);
  render(
    <ApiProvider api={api}>
      <Export root={ROOT} onNavigate={onNavigate} />
    </ApiProvider>,
  );
  return { onNavigate };
}

describe('Export', () => {
  it('plays the finished clip and toggles play and pause', async () => {
    setup();
    await waitFor(() => expect(document.querySelector('video')?.getAttribute('src')).toBe('file:///p/a/out/final.mp4'));
    fireEvent.click(screen.getByRole('button', { name: 'Play' }));
    expect(play).toHaveBeenCalled();
    fireEvent.click(await screen.findByRole('button', { name: 'Pause' }));
    expect(pause).toHaveBeenCalled();
    expect(screen.getByText('0:00 / 0:10')).toBeTruthy();
  });

  it('draws one block per line, one chip per zoom and a cross-fade marker, positioned by time', async () => {
    setup();
    const chip = await screen.findByText('2.4×');
    expect(chip.closest('[data-zoom]')?.getAttribute('style')).toContain('left: 10%');
    expect(screen.getByText('2.2×').closest('[data-zoom]')?.getAttribute('style')).toContain('left: 50%');
    expect(screen.getByRole('button', { name: 'Line 2' }).getAttribute('style')).toContain('left: 30%');
    expect(screen.getByText('cross-fade').closest('[data-crossfade]')?.getAttribute('style')).toContain('left: 80%');
  });

  it('clicking a line seeks to its start; Next and Previous zoom jump between zoom moments and name the current one', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Line 2' }));
    expect(seeks.at(-1)).toBe(3);
    fireEvent.click(screen.getByRole('button', { name: 'Next zoom' }));
    expect(seeks.at(-1)).toBe(5);
    expect(await screen.findByText('Zoom moment 2 of 2 · 2.2×')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Previous zoom' }));
    expect(seeks.at(-1)).toBe(1);
    expect(await screen.findByText('Zoom moment 1 of 2 · 2.4×')).toBeTruthy();
  });

  it('shows the facts about the clip and an estimated size (or a dash when unknown)', async () => {
    setup();
    await screen.findByText('1920 × 1080');
    expect(screen.getByText('MP4 · H.264')).toBeTruthy();
    expect(screen.getByText('30 fps')).toBeTruthy();
    expect(screen.getByText('≈ 18 MB')).toBeTruthy();
    cleanup();
    setup({ preview: { get: async () => preview({ sizeBytes: null }) } });
    await screen.findByText('Estimated size');
    expect(screen.getByText('—')).toBeTruthy();
  });

  it('marks the saved zoom strength; choosing another saves it and re-renders', async () => {
    const set = vi.fn(async (_r: string, p: object) => p);
    const rerender = vi.fn(async () => {});
    const { onNavigate } = setup({ settings: { set }, jobs: { rerender } });
    expect((await screen.findByRole('radio', { name: 'Balanced' })).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Punchy' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith(ROOT, { zoomStrength: 'punchy' }));
    await waitFor(() => expect(rerender).toHaveBeenCalledWith(ROOT));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: ROOT, kind: 'rerender' });
  });

  it('Export MP4 saves and offers Show in Finder; a cancelled dialog shows nothing', async () => {
    const reveal = vi.fn(async () => {});
    const exp = vi.fn(async () => ({ saved: '/Users/me/Movies/Add a customer.mp4' }));
    setup({ media: { export: exp }, projects: { reveal } });
    fireEvent.click(await screen.findByRole('button', { name: 'Export MP4' }));
    await screen.findByText('Saved to /Users/me/Movies/Add a customer.mp4');
    fireEvent.click(screen.getByRole('button', { name: 'Show in Finder' }));
    expect(reveal).toHaveBeenCalledWith('/Users/me/Movies/Add a customer.mp4');
    cleanup();
    setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Export MP4' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Export MP4' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText(/Saved to/)).toBeNull();
  });

  it('an export that fails shows why and the button stays usable (Review Focus 5)', async () => {
    setup({ media: { export: async () => { throw new Error('Could not save the clip: disk full'); } } });
    fireEvent.click(await screen.findByRole('button', { name: 'Export MP4' }));
    await screen.findByText(/disk full/);
    expect((screen.getByRole('button', { name: 'Export MP4' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a project whose clip is not made yet says so and offers to make it', async () => {
    const makeClip = vi.fn(async () => {});
    const { onNavigate } = setup({ preview: { get: async () => { throw new Error('Make the clip first.'); } }, jobs: { makeClip } });
    await screen.findByText('The clip has not been made yet');
    fireEvent.click(screen.getByRole('button', { name: 'Make the clip' }));
    await waitFor(() => expect(makeClip).toHaveBeenCalledWith(ROOT));
    expect(onNavigate).toHaveBeenCalledWith({ name: 'job', root: ROOT, kind: 'make' });
  });

  it('any other load failure shows the error with Retry; "Start a new recording" opens Record', async () => {
    const a = setup();
    fireEvent.click(await screen.findByRole('button', { name: 'Start a new recording' }));
    expect(a.onNavigate).toHaveBeenCalledWith({ name: 'record' });
    cleanup();
    setup({ preview: { get: async () => { throw new Error('timemap unreadable'); } } });
    await screen.findByText('timemap unreadable');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
