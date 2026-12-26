import { describe, expect, it } from 'vitest';
import { checkSystem } from '../../src/app/service/system';
import { DEFAULTS } from '../../src/config';

const ok = async () => ({ stdout: '', stderr: '', code: 0 });
const fail = async () => ({ stdout: '', stderr: 'nope', code: 127 });

describe('checkSystem', () => {
  it('passes when every tool answers and the voice Python exists', async () => {
    const r = await checkSystem(ok, () => true, DEFAULTS);
    expect(r.map((c) => c.id)).toEqual(['ffmpeg', 'ffprobe', 'whisper-cli', 'ollama', 'tts-python']);
    expect(r.every((c) => c.ok && c.fix === '')).toBe(true);
  });

  it('gives each missing tool its own install command', async () => {
    const run = async (bin: string) => (bin === 'whisper-cli' || bin === 'ollama' ? fail() : ok());
    const r = await checkSystem(run as never, () => true, DEFAULTS);
    const byId = Object.fromEntries(r.map((c) => [c.id, c]));
    expect(byId['whisper-cli']).toMatchObject({ ok: false, fix: 'brew install whisper-cpp' });
    expect(byId.ollama).toMatchObject({ ok: false, fix: 'brew install ollama' });
    expect(byId.ffmpeg.ok).toBe(true);
  });

  it('tells how to build the voice environment when its Python is missing', async () => {
    const r = await checkSystem(ok, () => false, DEFAULTS);
    const py = r.find((c) => c.id === 'tts-python')!;
    expect(py.ok).toBe(false);
    expect(py.fix).toContain('uv venv tools/tts/.venv');
    expect(py.fix).toContain('tools/tts/requirements.txt');
  });

  it('treats a command that throws as missing', async () => {
    const boom = async () => {
      throw new Error('spawn failed');
    };
    const r = await checkSystem(boom as never, () => true, DEFAULTS);
    expect(r.find((c) => c.id === 'ffmpeg')?.ok).toBe(false);
  });
});
