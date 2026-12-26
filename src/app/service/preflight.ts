import type { ModelId, ModelInfo } from './models';
import type { ToolCheck } from './system';

export type PreflightKind = 'process' | 'rewrite' | 'make' | 'rerender';

/** What each kind of job cannot run without. */
export function requirementsFor(kind: PreflightKind): { models: ModelId[]; tools: ToolCheck['id'][] } {
  switch (kind) {
    case 'process': return { models: ['whisper', 'qwen'], tools: ['ffmpeg', 'ffprobe', 'whisper-cli', 'ollama'] };
    case 'rewrite': return { models: ['qwen'], tools: ['ollama'] };
    case 'make': return { models: ['kokoro'], tools: ['ffmpeg', 'ffprobe', 'tts-python'] };
    case 'rerender': return { models: [], tools: ['ffmpeg', 'ffprobe'] };
  }
}

/** The first thing the job needs and does not have, as a sentence that names the fix; null when all is in place. */
export function findMissing(kind: PreflightKind, models: ModelInfo[], tools: ToolCheck[]): string | null {
  const need = requirementsFor(kind);
  for (const id of need.models) {
    const m = models.find((x) => x.id === id);
    if (!m || m.state !== 'ready') return `Missing: ${m?.name ?? id} — download it in Models first.`;
  }
  for (const id of need.tools) {
    const t = tools.find((x) => x.id === id);
    if (!t || !t.ok) return `Missing: ${t?.name ?? id} — ${t?.fix || 'install it first.'}`;
  }
  return null;
}
