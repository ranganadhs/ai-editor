// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ModelEvent, ModelInfo, ToolCheck } from '../../src/app/api';
import { ApiProvider } from '../../src/app/renderer/apiContext';
import { formatBytes } from '../../src/app/renderer/format';
import { Models } from '../../src/app/renderer/screens/Models';
import { fakeApi } from './fakeApi';

afterEach(cleanup);

const GB = 1024 ** 3;
const info = (id: ModelInfo['id'], over: Partial<ModelInfo> = {}): ModelInfo => ({
  id, name: { whisper: 'Speech recognition', kokoro: 'Narration voice', qwen: 'Script writer' }[id], purpose: `${id} purpose`, license: 'MIT',
  sizeBytes: { whisper: 487_614_201, kokoro: 353_719_767, qwen: 4_700_000_000 }[id], state: 'missing', bytesOnDisk: 0, ...over,
});
const ready = (id: ModelInfo['id']) => info(id, { state: 'ready', bytesOnDisk: info(id).sizeBytes });
const tool = (id: ToolCheck['id'], ok = true, fix = ''): ToolCheck => ({ id, name: id, ok, fix });
const tools = (bad: Partial<Record<ToolCheck['id'], string>> = {}) => (['ffmpeg', 'ffprobe', 'whisper-cli', 'ollama', 'tts-python'] as const).map((t) => (t in bad ? tool(t, false, bad[t]) : tool(t)));

function setup(over: { models?: ModelInfo[]; tools?: ToolCheck[]; api?: Record<string, object>; mode?: 'firstrun' | 'manage' } = {}) {
  let emit: (e: ModelEvent) => void = () => {};
  let models = over.models ?? [info('whisper'), info('kokoro'), info('qwen')];
  const onNavigate = vi.fn();
  const api = fakeApi({
    models: { status: async () => models, download: async () => {}, pause: async () => {}, remove: async () => {}, onProgress: (cb: (e: ModelEvent) => void) => ((emit = cb), () => {}), ...over.api?.models },
    system: { check: async () => over.tools ?? tools() },
  } as never);
  render(
    <ApiProvider api={api}>
      <Models mode={over.mode ?? 'firstrun'} onNavigate={onNavigate} />
    </ApiProvider>,
  );
  return { onNavigate, send: (e: ModelEvent) => act(() => emit(e)), setModels: (m: ModelInfo[]) => (models = m) };
}
const row = (name: string) => screen.getByText(name).closest('[data-model]') as HTMLElement;

describe('formatBytes', () => {
  it.each([[487_614_201, '465 MB'], [4_700_000_000, '4.4 GB'], [0, '0 MB'], [28_214_398, '27 MB']])('%i -> %s', (n, s) => expect(formatBytes(n)).toBe(s));
});

describe('Models', () => {
  it('lists the three models with size, licence and state', async () => {
    setup({ models: [ready('whisper'), info('kokoro'), info('qwen', { state: 'partial', bytesOnDisk: 1 * GB })] });
    await screen.findByText('Speech recognition');
    expect(row('Speech recognition').getAttribute('data-state')).toBe('ready');
    expect(within(row('Speech recognition')).getByText(/465 MB/)).toBeTruthy();
    expect(row('Narration voice').getAttribute('data-state')).toBe('missing');
    expect(row('Script writer').getAttribute('data-state')).toBe('partial');
    expect(screen.getByText(/Needs .* more/)).toBeTruthy();
  });

  it('Download starts it and progress events fill the bar and the sentence', async () => {
    const download = vi.fn(async () => {});
    const { send } = setup({ api: { models: { download } } });
    await screen.findByText('Script writer');
    fireEvent.click(within(row('Script writer')).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(download).toHaveBeenCalledWith('qwen'));
    await send({ type: 'model-progress', id: 'qwen', done: 2.9 * GB, total: 4.7 * GB });
    expect(within(row('Script writer')).getByText('62%')).toBeTruthy();
    expect(within(row('Script writer')).getByText(/2\.9 GB of 4\.4 GB|2\.9 GB of 4\.7 GB/)).toBeTruthy();
    expect(row('Script writer').getAttribute('data-state')).toBe('downloading');
  });

  it('Pause turns into Resume, which downloads again', async () => {
    const pause = vi.fn(async () => {});
    const download = vi.fn(async () => {});
    const { send } = setup({ api: { models: { pause, download } } });
    await screen.findByText('Script writer');
    fireEvent.click(within(row('Script writer')).getByRole('button', { name: 'Download' }));
    await send({ type: 'model-progress', id: 'qwen', done: 100, total: 1000 });
    fireEvent.click(within(row('Script writer')).getByRole('button', { name: 'Pause' }));
    expect(pause).toHaveBeenCalledWith('qwen');
    await send({ type: 'model-paused', id: 'qwen' });
    expect(row('Script writer').getAttribute('data-state')).toBe('paused');
    fireEvent.click(within(row('Script writer')).getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(download).toHaveBeenCalledTimes(2));
  });

  it('a failed download shows its reason with a way to try again', async () => {
    const download = vi.fn(async () => {});
    const { send } = setup({ api: { models: { download } } });
    await screen.findByText('Script writer');
    await send({ type: 'model-error', id: 'qwen', message: 'Not enough disk space: need 5.0 GB free, have 1.0 GB.' });
    expect(within(row('Script writer')).getByText(/Not enough disk space/)).toBeTruthy();
    fireEvent.click(within(row('Script writer')).getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(download).toHaveBeenCalledWith('qwen'));
  });

  it('a download that cannot even start shows why', async () => {
    setup({ api: { models: { download: async () => { throw new Error('A download is already running.'); } } } });
    await screen.findByText('Script writer');
    fireEvent.click(within(row('Script writer')).getByRole('button', { name: 'Download' }));
    expect(await within(row('Script writer')).findByText(/already running/)).toBeTruthy();
  });

  it('Delete asks first; saying no does nothing, yes deletes and reloads', async () => {
    const remove = vi.fn(async () => {});
    const confirm = vi.spyOn(window, 'confirm');
    const ctl = setup({ models: [ready('whisper'), ready('kokoro'), ready('qwen')], api: { models: { remove } }, mode: 'manage' });
    await screen.findByText('Speech recognition');
    confirm.mockReturnValueOnce(false);
    fireEvent.click(within(row('Speech recognition')).getByRole('button', { name: 'Delete' }));
    expect(remove).not.toHaveBeenCalled();
    ctl.setModels([info('whisper'), ready('kokoro'), ready('qwen')]);
    confirm.mockReturnValueOnce(true);
    fireEvent.click(within(row('Speech recognition')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith('whisper'));
    expect(confirm).toHaveBeenCalledWith('Delete Speech recognition? You can download it again later.');
    await waitFor(() => expect(row('Speech recognition').getAttribute('data-state')).toBe('missing'));
  });

  it('a refused delete shows the reason', async () => {
    setup({ models: [ready('whisper'), ready('kokoro'), ready('qwen')], mode: 'manage', api: { models: { remove: async () => { throw new Error('That model is in use by a running job.'); } } } });
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(within(await screen.findByText('Speech recognition').then(() => row('Speech recognition'))).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/in use by a running job/)).toBeTruthy();
  });

  it('Continue stays disabled until every model is ready and every tool is found, then opens Home', async () => {
    const a = setup({ models: [ready('whisper'), ready('kokoro'), info('qwen')] });
    await screen.findByText('Speech recognition');
    expect((screen.getByRole('button', { name: /Continue/ }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const b = setup({ models: [ready('whisper'), ready('kokoro'), ready('qwen')], tools: tools({ ollama: 'brew install ollama' }) });
    await screen.findByText('Speech recognition');
    expect((screen.getByRole('button', { name: /Continue/ }) as HTMLButtonElement).disabled).toBe(true);
    cleanup();
    const c = setup({ models: [ready('whisper'), ready('kokoro'), ready('qwen')] });
    await screen.findByText('Speech recognition');
    fireEvent.click(screen.getByRole('button', { name: /Continue/ }));
    expect(c.onNavigate).toHaveBeenCalledWith({ name: 'home' });
    void a; void b;
  });

  it('shows what is missing on this Mac with its install command and a Copy button', async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    setup({ tools: tools({ 'whisper-cli': 'brew install whisper-cpp' }) });
    await screen.findByText('brew install whisper-cpp');
    fireEvent.click(screen.getByRole('button', { name: 'Copy brew install whisper-cpp' }));
    expect(writeText).toHaveBeenCalledWith('brew install whisper-cpp');
  });

  it('Download all runs the missing models one after another', async () => {
    const download = vi.fn(async () => {});
    const { send } = setup({ models: [ready('whisper'), info('kokoro'), info('qwen')], api: { models: { download } } });
    await screen.findByText('Narration voice');
    fireEvent.click(screen.getByRole('button', { name: 'Download all' }));
    await waitFor(() => expect(download).toHaveBeenCalledWith('kokoro'));
    expect(row('Script writer').getAttribute('data-state')).toBe('queued');
    expect(download).toHaveBeenCalledTimes(1);
    await send({ type: 'model-done', id: 'kokoro' });
    await waitFor(() => expect(download).toHaveBeenCalledWith('qwen'));
  });

  it('pausing during Download all frees the rows that were queued (they get buttons again)', async () => {
    const { send } = setup({ models: [info('whisper'), info('kokoro'), info('qwen')], api: { models: { download: async () => {} } } });
    await screen.findByText('Narration voice');
    fireEvent.click(screen.getByRole('button', { name: 'Download all' }));
    await waitFor(() => expect(row('Narration voice').getAttribute('data-state')).toBe('queued'));
    await send({ type: 'model-paused', id: 'whisper' });
    await waitFor(() => expect(row('Narration voice').getAttribute('data-state')).toBe('missing'));
    expect(within(row('Narration voice')).getByRole('button', { name: 'Download' })).toBeTruthy();
    expect(row('Script writer').getAttribute('data-state')).toBe('missing');
  });

  it('manage mode has no Continue; a failing load shows Retry', async () => {
    setup({ mode: 'manage' });
    await screen.findByText('Speech recognition');
    expect(screen.queryByRole('button', { name: /Continue/ })).toBeNull();
    cleanup();
    setup({ mode: 'manage', api: { models: { status: async () => { throw new Error('cannot read models'); } } } });
    await screen.findByText('cannot read models');
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });
});
