import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkTools } from '../src/doctor';
import { DEFAULTS } from '../src/config';

type Run = Parameters<typeof checkTools>[0];

function fakeRun(missing: string[] = []): Run {
  return async (cmd) => ({
    stdout: '',
    stderr: '',
    code: missing.includes(cmd) ? 127 : 0,
  });
}

function fakeFetch(models: string[] | 'down'): typeof fetch {
  return (async () => {
    if (models === 'down') throw new Error('ECONNREFUSED');
    return {
      ok: true,
      json: async () => ({ models: models.map((name) => ({ name })) }),
    } as Response;
  }) as typeof fetch;
}

async function configWithFiles() {
  const dir = await mkdtemp(join(tmpdir(), 'dp-doctor-'));
  await mkdir(join(dir, 'kokoro'), { recursive: true });
  const whisperModel = join(dir, 'ggml.bin');
  await writeFile(whisperModel, 'x');
  await writeFile(join(dir, 'kokoro', 'kokoro-v1.0.onnx'), 'x');
  await writeFile(join(dir, 'kokoro', 'voices-v1.0.bin'), 'x');
  return { ...DEFAULTS, whisperModel, ttsModelDir: join(dir, 'kokoro') };
}

const find = (r: Awaited<ReturnType<typeof checkTools>>, name: string) =>
  r.find((c) => c.name === name)!;

describe('checkTools', () => {
  it('reports ffmpeg missing with fix "brew install ffmpeg"', async () => {
    const cfg = await configWithFiles();
    const r = await checkTools(fakeRun(['ffmpeg']), fakeFetch([cfg.ollamaModel]), cfg);
    expect(find(r, 'ffmpeg')).toMatchObject({ ok: false, fix: 'brew install ffmpeg' });
  });

  it('reports whisper-cli missing with fix "brew install whisper-cpp"', async () => {
    const cfg = await configWithFiles();
    const r = await checkTools(fakeRun(['whisper-cli']), fakeFetch([cfg.ollamaModel]), cfg);
    expect(find(r, 'whisper-cli')).toMatchObject({ ok: false, fix: 'brew install whisper-cpp' });
  });

  it('reports ollama unreachable with fix "ollama serve"', async () => {
    const cfg = await configWithFiles();
    const r = await checkTools(fakeRun(), fakeFetch('down'), cfg);
    expect(find(r, 'ollama')).toMatchObject({ ok: false });
    expect(find(r, 'ollama').fix).toContain('ollama serve');
  });

  it('reports ollama model not pulled with the pull command', async () => {
    const cfg = await configWithFiles();
    const r = await checkTools(fakeRun(), fakeFetch(['other:1b']), cfg);
    expect(find(r, 'ollama model').fix).toBe(`ollama pull ${cfg.ollamaModel}`);
  });

  it('reports model file missing with the path', async () => {
    const cfg = { ...(await configWithFiles()), whisperModel: '/nope/ggml-missing.bin' };
    const r = await checkTools(fakeRun(), fakeFetch([cfg.ollamaModel]), cfg);
    const c = find(r, 'whisper model');
    expect(c.ok).toBe(false);
    expect(c.fix).toContain('/nope/ggml-missing.bin');
  });

  it('all ok when everything present', async () => {
    const cfg = await configWithFiles();
    const r = await checkTools(fakeRun(), fakeFetch([cfg.ollamaModel]), cfg);
    expect(r.filter((c) => !c.ok)).toEqual([]);
  });
});
