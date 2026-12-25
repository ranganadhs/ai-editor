import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Root of this package (the folder with package.json), so paths never depend on the current directory. */
export const PKG_ROOT = fileURLToPath(new URL('..', import.meta.url));
export const FETCH_MODELS = join(PKG_ROOT, 'scripts', 'fetch-models.sh');

// Model defaults are placeholders until Task 11 (model evaluation) pins them.
export const DEFAULTS = {
  fps: 30,
  whisperModel: join(PKG_ROOT, 'models', 'whisper', 'ggml-small.en.bin'),
  ollamaModel: 'qwen2.5:7b-instruct',
  ollamaHost: 'http://127.0.0.1:11434',
  ttsVoice: 'af_sarah',
  ttsModelDir: join(PKG_ROOT, 'models', 'kokoro'),
  ttsPython: join(PKG_ROOT, 'tools', 'tts', '.venv', 'bin', 'python'),
};
export type Config = typeof DEFAULTS;
