import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { FETCH_MODELS, PKG_ROOT, type Config } from './config';
import type { runCommand } from './lib/exec';

export interface Check {
  name: string;
  ok: boolean;
  fix: string;
}

export async function checkTools(
  run: typeof runCommand,
  fetchFn: typeof fetch,
  cfg: Config,
): Promise<Check[]> {
  const checks: Check[] = [];
  const cmd = async (name: string, bin: string, args: string[], fix: string) => {
    const r = await run(bin, args);
    checks.push({ name, ok: r.code === 0, fix: r.code === 0 ? '' : fix });
  };
  await cmd('ffmpeg', 'ffmpeg', ['-version'], 'brew install ffmpeg');
  await cmd('ffprobe', 'ffprobe', ['-version'], 'brew install ffmpeg');
  await cmd('whisper-cli', 'whisper-cli', ['--help'], 'brew install whisper-cpp');

  let models: string[] | null = null;
  try {
    const res = await fetchFn(`${cfg.ollamaHost}/api/tags`);
    if (res.ok) {
      const body = (await res.json()) as { models?: { name: string }[] };
      models = (body.models ?? []).map((m) => m.name);
    }
  } catch {
    models = null;
  }
  checks.push({
    name: 'ollama',
    ok: models !== null,
    fix: models !== null ? '' : `ollama is not reachable at ${cfg.ollamaHost}; start it with: ollama serve`,
  });
  const hasModel = models?.some((m) => m === cfg.ollamaModel || m.startsWith(`${cfg.ollamaModel}:`)) ?? false;
  checks.push({
    name: 'ollama model',
    ok: hasModel,
    fix: hasModel ? '' : `ollama pull ${cfg.ollamaModel}`,
  });

  const file = (name: string, path: string, fix: string) =>
    checks.push({ name, ok: existsSync(path), fix: existsSync(path) ? '' : `missing ${path}; ${fix}` });
  file('whisper model', cfg.whisperModel, `run: bash ${FETCH_MODELS} whisper`);
  file('kokoro model', join(cfg.ttsModelDir, 'kokoro-v1.0.onnx'), `run: bash ${FETCH_MODELS} kokoro`);
  file('kokoro voices', join(cfg.ttsModelDir, 'voices-v1.0.bin'), `run: bash ${FETCH_MODELS} kokoro`);

  const ttsFix = `uv venv ${PKG_ROOT}tools/tts/.venv && uv pip install --python ${cfg.ttsPython} -r ${PKG_ROOT}tools/tts/requirements.txt`;
  await cmd(
    'tts python',
    cfg.ttsPython,
    ['-c', 'import kokoro_onnx'],
    ttsFix,
  );
  return checks;
}
