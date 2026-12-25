import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AudioSource } from './audio';

/** A stand-in microphone for tests: a 3-second opus tone, so the pipeline has audio without a person speaking. */
export class ToneAudio implements AudioSource {
  private cb: ((c: Buffer) => void) | null = null;
  private readonly tone: Buffer;
  constructor() {
    const file = join(mkdtempSync(join(tmpdir(), 'dp-tone-')), 'tone.webm');
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:a', 'libopus', file]);
    this.tone = readFileSync(file);
  }
  onChunk(cb: (c: Buffer) => void): void {
    this.cb = cb;
  }
  async start() {
    setTimeout(() => this.cb?.(this.tone), 50);
    return { startEpochMs: Date.now() };
  }
  async stop() {}
}
