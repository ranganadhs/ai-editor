import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULTS, type Config } from '../../config';
import { runCommand } from '../../lib/exec';

export interface ToolCheck {
  id: 'ffmpeg' | 'ffprobe' | 'whisper-cli' | 'ollama' | 'tts-python';
  name: string;
  ok: boolean;
  /** What to run to fix it; empty when ok. */
  fix: string;
}

const VOICE_FIX = 'uv venv tools/tts/.venv && uv pip install --python tools/tts/.venv/bin/python -r tools/tts/requirements.txt';

/** Looks for the programs the engine runs. They are detected, not bundled: this version runs on a Mac set up with Homebrew. */
export async function checkSystem(
  run: typeof runCommand = runCommand,
  exists: (path: string) => boolean = existsSync,
  cfg: Config = DEFAULTS,
): Promise<ToolCheck[]> {
  const tool = async (id: ToolCheck['id'], name: string, bin: string, args: string[], fix: string): Promise<ToolCheck> => {
    let ok = false;
    try {
      ok = (await run(bin, args)).code === 0;
    } catch {
      ok = false;
    }
    return { id, name, ok, fix: ok ? '' : fix };
  };
  const python = exists(resolve(cfg.ttsPython));
  return [
    await tool('ffmpeg', 'FFmpeg', 'ffmpeg', ['-version'], 'brew install ffmpeg'),
    await tool('ffprobe', 'FFprobe', 'ffprobe', ['-version'], 'brew install ffmpeg'),
    await tool('whisper-cli', 'Whisper (speech to text)', 'whisper-cli', ['--help'], 'brew install whisper-cpp'),
    await tool('ollama', 'Ollama (script writer)', 'ollama', ['--version'], 'brew install ollama'),
    { id: 'tts-python', name: 'Voice environment (Python)', ok: python, fix: python ? '' : VOICE_FIX },
  ];
}
