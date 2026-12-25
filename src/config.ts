// Model defaults are placeholders until Task 11 (model evaluation) pins them.
export const DEFAULTS = {
  fps: 30,
  whisperModel: 'models/whisper/ggml-small.en.bin',
  ollamaModel: 'qwen2.5:7b-instruct',
  ollamaHost: 'http://127.0.0.1:11434',
  ttsVoice: 'af_sarah',
  ttsModelDir: 'models/kokoro',
  ttsPython: 'tools/tts/.venv/bin/python',
};
export type Config = typeof DEFAULTS;
