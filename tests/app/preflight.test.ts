import { describe, expect, it } from 'vitest';
import { findMissing, requirementsFor } from '../../src/app/service/preflight';
import type { ModelInfo } from '../../src/app/service/models';
import type { ToolCheck } from '../../src/app/service/system';

const model = (id: ModelInfo['id'], state: ModelInfo['state'] = 'ready'): ModelInfo => ({ id, name: { whisper: 'Speech model', kokoro: 'Narration voice', qwen: 'Script writer' }[id], purpose: '', license: '', sizeBytes: 1, state, bytesOnDisk: 1 });
const tool = (id: ToolCheck['id'], ok = true): ToolCheck => ({ id, name: { ffmpeg: 'FFmpeg', ffprobe: 'FFprobe', 'whisper-cli': 'Whisper (speech to text)', ollama: 'Ollama (script writer)', 'tts-python': 'Voice environment (Python)' }[id], ok, fix: ok ? '' : `fix-${id}` });
const allModels = () => [model('whisper'), model('kokoro'), model('qwen')];
const allTools = () => (['ffmpeg', 'ffprobe', 'whisper-cli', 'ollama', 'tts-python'] as const).map((t) => tool(t));

describe('requirementsFor', () => {
  it('lists what each kind of job needs', () => {
    expect(requirementsFor('process')).toEqual({ models: ['whisper', 'qwen'], tools: ['ffmpeg', 'ffprobe', 'whisper-cli', 'ollama'] });
    expect(requirementsFor('rewrite')).toEqual({ models: ['qwen'], tools: ['ollama'] });
    expect(requirementsFor('make')).toEqual({ models: ['kokoro'], tools: ['ffmpeg', 'ffprobe', 'tts-python'] });
    expect(requirementsFor('rerender')).toEqual({ models: [], tools: ['ffmpeg', 'ffprobe'] });
  });
});

describe('findMissing', () => {
  it('is null when everything needed is there', () => {
    for (const k of ['process', 'rewrite', 'make', 'rerender'] as const) expect(findMissing(k, allModels(), allTools())).toBeNull();
  });

  it('names the first missing model and says where to get it', () => {
    const models = [model('whisper', 'missing'), model('kokoro'), model('qwen', 'missing')];
    expect(findMissing('process', models, allTools())).toBe('Missing: Speech model — download it in Models first.');
  });

  it('a half-downloaded model counts as missing', () => {
    expect(findMissing('make', [model('whisper'), model('kokoro', 'partial'), model('qwen')], allTools())).toMatch(/^Missing: Narration voice/);
  });

  it('names a missing tool with its fix command', () => {
    const tools = allTools().map((t) => (t.id === 'whisper-cli' ? tool('whisper-cli', false) : t));
    expect(findMissing('process', allModels(), tools)).toBe('Missing: Whisper (speech to text) — fix-whisper-cli');
  });

  it('ignores things the job does not need', () => {
    const models = [model('whisper', 'missing'), model('kokoro', 'missing'), model('qwen')];
    const tools = allTools().map((t) => (t.id === 'tts-python' ? tool('tts-python', false) : t));
    expect(findMissing('rewrite', models, tools)).toBeNull();
    expect(findMissing('rerender', models, tools)).toBeNull();
  });
});
