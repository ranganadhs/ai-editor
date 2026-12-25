import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { runCommand } from '../lib/exec';

export type MicAccessResult = { ok: true } | { ok: false; message: string };

export interface MediaAccess {
  getMediaAccessStatus(type: 'microphone'): string;
  askForMediaAccess(type: 'microphone'): Promise<boolean>;
}

const WHERE = 'Open System Settings → Privacy & Security → Microphone, switch AI Editor on, then restart the app.';

export async function ensureMicAccess(sp: MediaAccess): Promise<MicAccessResult> {
  const status = sp.getMediaAccessStatus('microphone');
  if (status === 'granted') return { ok: true };
  if (status === 'denied') return { ok: false, message: `Microphone access is turned off. ${WHERE}` };
  if (status === 'restricted') {
    return {
      ok: false,
      message:
        'Microphone access is restricted on this Mac, so AI Editor cannot record your voice. ' +
        'Ask whoever manages this Mac to allow it (System Settings → Privacy & Security → Microphone).',
    };
  }
  const granted = await sp.askForMediaAccess('microphone');
  return granted ? { ok: true } : { ok: false, message: `Microphone access was refused. ${WHERE}` };
}

/** Turns the browser's raw "Name: message" microphone error into something a person can act on. */
export function describeMicError(raw: string): string {
  if (/^NotFoundError|DevicesNotFound|Requested device not found/i.test(raw)) {
    return 'No microphone was found. Plug one in or choose an input in System Settings → Sound → Input, then try again.';
  }
  if (/^NotAllowedError|PermissionDenied|Permission denied/i.test(raw)) return `Microphone access is turned off. ${WHERE}`;
  return `Could not use the microphone: ${raw}`;
}

/** ffmpeg options (placed after `-i`) that line the microphone up with the start of the recording. */
export function micFilterArgs(offsetMs: number): string[] {
  const tail = ['-ar', '16000', '-ac', '1', '-sample_fmt', 's16'];
  const ms = Math.round(offsetMs);
  if (ms > 0) return ['-af', `adelay=${ms}:all=1`, ...tail];
  if (ms < 0) return ['-ss', String(-ms / 1000), ...tail];
  return tail;
}

/** Converts `raw/mic.webm` (what MediaRecorder wrote) into the `raw/mic.wav` the pipeline reads. */
export async function finalizeMic(rawDir: string, offsetMs: number): Promise<void> {
  const webm = join(rawDir, 'mic.webm');
  try {
    await access(webm);
  } catch {
    throw new Error(`mic.webm not found in ${rawDir}; the microphone recorded nothing`);
  }
  const r = await runCommand('ffmpeg', ['-y', '-i', webm, ...micFilterArgs(offsetMs), join(rawDir, 'mic.wav')]);
  if (r.code === 127) throw new Error('ffmpeg not found; install it with: brew install ffmpeg');
  if (r.code !== 0) throw new Error(`ffmpeg could not convert the microphone audio: ${r.stderr.trim().split('\n').slice(-3).join(' | ')}`);
}

export interface AudioSource {
  /** Resolves with the wall-clock time at which audio capture really began. */
  start(): Promise<{ startEpochMs: number }>;
  stop(): Promise<void>;
  onChunk(cb: (chunk: Buffer) => void): void;
}
