// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { App } from '../../src/app/renderer/App';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

describe('App', () => {
  it('renders the shell with a Projects heading once the first check has settled', async () => {
    render(
      <ApiProvider api={fakeApi({ jobs: { current: async () => null }, projects: { list: async () => [] } })}>
        <App />
      </ApiProvider>,
    );
    expect(await screen.findByRole('heading', { name: 'Projects' })).toBeTruthy();
  });
});

describe('App startup', () => {
  const ready = (id: 'whisper' | 'kokoro' | 'qwen', state: 'ready' | 'missing') => ({ id, name: id, purpose: '', license: '', sizeBytes: 1, state, bytesOnDisk: state === 'ready' ? 1 : 0 });
  const toolsOk: { id: 'ffmpeg' | 'ollama'; name: string; ok: boolean; fix: string }[] = [{ id: 'ffmpeg', name: 'FFmpeg', ok: true, fix: '' }];
  const make = (models: ReturnType<typeof ready>[], tools = toolsOk) =>
    fakeApi({ jobs: { current: async () => null }, projects: { list: async () => [] }, models: { status: async () => models, onProgress: () => () => {} }, system: { check: async () => tools } } as never);

  it('opens the first-run screen when a model is missing', async () => {
    render(<ApiProvider api={make([ready('whisper', 'ready'), ready('kokoro', 'missing'), ready('qwen', 'ready')])}><App /></ApiProvider>);
    expect(await screen.findByRole('heading', { name: 'Set up your local models' })).toBeTruthy();
  });

  it('opens the first-run screen when a tool is missing', async () => {
    render(<ApiProvider api={make([ready('whisper', 'ready'), ready('kokoro', 'ready'), ready('qwen', 'ready')], [{ id: 'ollama', name: 'Ollama', ok: false, fix: 'brew install ollama' }])}><App /></ApiProvider>);
    expect(await screen.findByRole('heading', { name: 'Set up your local models' })).toBeTruthy();
  });

  it('shows no screen at all until the first check has finished (no flash of Projects before setup)', async () => {
    let resolveStatus!: (m: ReturnType<typeof ready>[]) => void;
    const api = fakeApi({
      jobs: { current: async () => null },
      projects: { list: async () => [] },
      models: { status: () => new Promise((r) => (resolveStatus = r as never)), onProgress: () => () => {} },
      system: { check: async () => toolsOk },
    } as never);
    render(<ApiProvider api={api}><App /></ApiProvider>);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('heading', { name: 'Projects' })).toBeNull();
    resolveStatus([ready('whisper', 'missing'), ready('kokoro', 'ready'), ready('qwen', 'ready')]);
    expect(await screen.findByRole('heading', { name: 'Set up your local models' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Projects' })).toBeNull();
  });

  it('goes straight to Projects when everything is in place', async () => {
    render(<ApiProvider api={make([ready('whisper', 'ready'), ready('kokoro', 'ready'), ready('qwen', 'ready')])}><App /></ApiProvider>);
    expect(await screen.findByRole('heading', { name: 'Projects' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Set up your local models' })).toBeNull();
  });

  it('the sidebar opens the Models page', async () => {
    render(<ApiProvider api={make([ready('whisper', 'ready'), ready('kokoro', 'ready'), ready('qwen', 'ready')])}><App /></ApiProvider>);
    await screen.findByRole('heading', { name: 'Projects' });
    fireEvent.click(screen.getByRole('button', { name: /Models/ }));
    expect(await screen.findByRole('heading', { name: 'Models' })).toBeTruthy();
  });
});
