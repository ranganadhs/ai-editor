import { spawn } from 'node:child_process';
import { copyFile, rename, rm, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { DEFAULTS, PKG_ROOT, type Config } from '../../config';
import { projectPaths } from '../../project/paths';
import type { VoiceInfo } from '../api';

/** A short list of the English Kokoro voices; the ids are what the speech engine takes. */
export const VOICES: VoiceInfo[] = [
  { id: 'af_sarah', name: 'Sarah', description: 'Calm and clear · US English' },
  { id: 'af_bella', name: 'Bella', description: 'Warm and expressive · US English' },
  { id: 'af_nicole', name: 'Nicole', description: 'Soft and steady · US English' },
  { id: 'af_heart', name: 'Heart', description: 'Friendly and bright · US English' },
  { id: 'am_adam', name: 'Adam', description: 'Deep and relaxed · US English' },
  { id: 'am_michael', name: 'Michael', description: 'Clear and confident · US English' },
  { id: 'bf_emma', name: 'Emma', description: 'Polished · British English' },
  { id: 'bm_george', name: 'George', description: 'Measured · British English' },
];

/**
 * Copies the finished clip to `dest`. The bytes go to `<dest>.partial` first and are moved into place only when
 * the copy is complete, so a failure never leaves a half-written file or destroys an existing one.
 */
export async function exportClip(root: string, dest: string, copy: typeof copyFile = copyFile): Promise<void> {
  const { final } = projectPaths(root);
  if (!(await stat(final).then(() => true, () => false))) throw new Error('The clip has not been made yet.');
  const partial = `${dest}.partial`;
  try {
    await copy(final, partial);
    await rename(partial, dest);
  } catch (e) {
    await rm(partial, { force: true });
    throw new Error(`Could not save the clip: ${(e as Error).message}`);
  }
}

const SAMPLE_TEXT = "Today I'll show you how to add a customer.";

/** Speaks one sentence with `voice` and returns a file url to the audio. Loads the voice model only for this call. */
export async function voiceSample(voice: string, cfg: Config = DEFAULTS): Promise<string> {
  if (!VOICES.some((v) => v.id === voice)) throw new Error(`Unknown voice: ${voice}`);
  const model = resolve(cfg.ttsModelDir, 'kokoro-v1.0.onnx');
  const voices = resolve(cfg.ttsModelDir, 'voices-v1.0.bin');
  const python = resolve(cfg.ttsPython);
  for (const f of [model, voices, python]) if (!existsSync(f)) throw new Error(`The voice is not set up yet (missing ${f}).`);
  const synth = join(PKG_ROOT, 'tools', 'tts', 'synth.py');
  const out = join(tmpdir(), `ai-editor-sample-${voice}.wav`);
  const child = spawn(python, [synth, '--model', model, '--voices', voices, '--voice', voice], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async (): Promise<{ ok?: boolean; ready?: boolean; error?: string }> => {
    for (;;) {
      const { value, done } = await lines.next();
      if (done) throw new Error('The voice stopped unexpectedly.');
      if (typeof value === 'string' && value.startsWith('{')) return JSON.parse(value);
    }
  };
  try {
    await next(); // ready
    child.stdin.write(JSON.stringify({ id: 0, text: SAMPLE_TEXT, out }) + '\n');
    const reply = await next();
    if (!reply.ok) throw new Error(`The voice could not speak: ${reply.error}`);
  } finally {
    child.stdin.end();
    child.kill();
  }
  return pathToFileURL(out).href;
}
