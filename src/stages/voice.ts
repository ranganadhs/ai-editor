import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { DEFAULTS, FETCH_MODELS, PKG_ROOT, type Config } from '../config';
import { projectPaths } from '../project/paths';
import { readJson, writeJson } from '../project/store';
import { ProjectMetaSchema, ScriptSchema, type GlossaryEntry, type ProjectMeta, type VoiceManifest } from '../project/types';

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Replaces glossary terms that have a `spoken` form, whole-word and case-insensitive, longest term first. */
export function applyPronunciation(text: string, glossary: GlossaryEntry[]): string {
  const entries = glossary.filter((g) => g.spoken).sort((a, b) => b.term.length - a.term.length);
  if (!entries.length) return text;
  const spoken = new Map(entries.map((g) => [g.term.toLowerCase(), g.spoken as string]));
  const alternation = entries.map((g) => escapeRegex(g.term)).join('|');
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternation})(?![\\p{L}\\p{N}])`, 'giu');
  return text.replace(re, (m) => spoken.get(m.toLowerCase()) ?? m);
}

/** The voice a project asks for, else the configured default. */
export function resolveVoice(meta: ProjectMeta, cfg: Config): string {
  return meta.settings?.voice ?? cfg.ttsVoice;
}

export function wavDurationMs(buf: Buffer): number {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a wav file (missing RIFF/WAVE header)');
  }
  let byteRate = 0;
  let pos = 12;
  while (pos + 8 <= buf.length) {
    const id = buf.toString('ascii', pos, pos + 4);
    const size = buf.readUInt32LE(pos + 4);
    if (id === 'fmt ') byteRate = buf.readUInt32LE(pos + 16);
    if (id === 'data') {
      if (!byteRate) throw new Error('wav data chunk before fmt chunk');
      const dataSize = Math.min(size, buf.length - pos - 8);
      return Math.round((dataSize / byteRate) * 1000);
    }
    pos += 8 + size + (size % 2);
  }
  throw new Error('wav file has no data chunk');
}

export async function runVoice(
  root: string,
  cfg: Config = DEFAULTS,
  report?: (fraction: number | null, detail?: string) => void,
  signal?: AbortSignal,
): Promise<VoiceManifest> {
  const p = projectPaths(root);
  const script = await readJson(p.script, ScriptSchema);
  if (script.status !== 'approved') {
    throw new Error('script not approved — run: ai-editor approve <project>');
  }
  const meta = await readJson(p.meta, ProjectMetaSchema);

  const model = resolve(cfg.ttsModelDir, 'kokoro-v1.0.onnx');
  const voices = resolve(cfg.ttsModelDir, 'voices-v1.0.bin');
  for (const f of [model, voices]) {
    if (!existsSync(f)) throw new Error(`TTS model file missing at ${f}; run: bash ${FETCH_MODELS} kokoro`);
  }
  const python = resolve(cfg.ttsPython);
  if (!existsSync(python)) {
    throw new Error(
      `TTS python not found at ${python}; run: uv venv ${PKG_ROOT}tools/tts/.venv && uv pip install --python ${python} -r ${PKG_ROOT}tools/tts/requirements.txt`,
    );
  }
  await mkdir(p.voiceDir, { recursive: true });

  const synth = fileURLToPath(new URL('../../tools/tts/synth.py', import.meta.url));
  const child = spawn(python, [synth, '--model', model, '--voices', voices, '--voice', resolveVoice(meta, cfg)], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const nextJson = async (): Promise<any> => {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error(`TTS process ended unexpectedly: ${stderr.trim().split('\n').slice(-3).join(' | ')}`);
      if (typeof value === 'string' && value.startsWith('{')) return JSON.parse(value);
    }
  };

  const manifest: VoiceManifest = { beats: [] };
  try {
    await nextJson(); // {"ready": true}
    for (const [i, beat] of script.beats.entries()) {
      if (signal?.aborted) throw new Error('cancelled');
      const file = `${beat.id}.wav`;
      const out = join(p.voiceDir, file);
      child.stdin.write(JSON.stringify({ id: beat.id, text: applyPronunciation(beat.text, meta.glossary), out }) + '\n');
      const reply = await nextJson();
      if (!reply.ok) throw new Error(`TTS failed for beat ${beat.id}: ${reply.error}`);
      manifest.beats.push({ id: beat.id, file, durationMs: wavDurationMs(await readFile(out)) });
      report?.((i + 1) / script.beats.length, `line ${i + 1} of ${script.beats.length}`);
    }
  } finally {
    child.stdin.end();
    child.kill();
  }
  await writeJson(p.voiceManifest, manifest);
  return manifest;
}
