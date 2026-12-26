import { describe, expect, it } from 'vitest';
import { access, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../../src/lib/exec';
import { applyPronunciation, runVoice, wavDurationMs } from '../../src/stages/voice';
import { projectPaths } from '../../src/project/paths';
import { readJson, writeJson } from '../../src/project/store';
import { VoiceManifestSchema, type ProjectMeta, type Script } from '../../src/project/types';

function wav(sampleRate: number, samples: number): Buffer {
  const dataSize = samples * 2;
  const b = Buffer.alloc(44 + dataSize);
  b.write('RIFF', 0);
  b.writeUInt32LE(36 + dataSize, 4);
  b.write('WAVE', 8);
  b.write('fmt ', 12);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sampleRate, 24);
  b.writeUInt32LE(sampleRate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(dataSize, 40);
  return b;
}

describe('applyPronunciation', () => {
  it('respells Gradebook as "Grade book" case-insensitively, whole word only', () => {
    const g = [{ term: 'Gradebook', spoken: 'Grade book' }];
    expect(applyPronunciation('Open the gradebook and the Gradebook, not Gradebooks.', g)).toBe(
      'Open the Grade book and the Grade book, not Gradebooks.',
    );
  });
  it('longest term wins, in a single pass', () => {
    const g = [
      { term: 'Acme', spoken: 'Ack me' },
      { term: 'Acme Dashboard', spoken: 'Acme Dash board' },
    ];
    expect(applyPronunciation('Welcome to Acme Dashboard and Acme.', g)).toBe(
      'Welcome to Acme Dash board and Ack me.',
    );
  });
  it('ignores entries without a spoken form and treats terms literally', () => {
    expect(applyPronunciation('Use C++ now', [{ term: 'C++', spoken: 'C plus plus' }, { term: 'Now' }])).toBe(
      'Use C plus plus now',
    );
  });
});

describe('wavDurationMs', () => {
  it('is 500 for 12 000 samples at 24 kHz mono 16-bit', () => {
    expect(wavDurationMs(wav(24_000, 12_000))).toBe(500);
  });
  it('rejects a buffer that is not a wav file', () => {
    expect(() => wavDurationMs(Buffer.from('nope'))).toThrow(/wav/i);
  });
});

describe('runVoice', () => {
  async function project(status: Script['status']) {
    const root = await mkdtemp(join(tmpdir(), 'dp-voice-'));
    const p = projectPaths(root);
    const meta: ProjectMeta = {
      version: 1,
      viewport: { width: 1280, height: 720, dpr: 1 },
      fps: 30,
      srcDurationMs: 5000,
      glossary: [],
      stages: {},
    };
    await writeJson(p.meta, meta);
    const script: Script = {
      status,
      beats: [{ id: 0, text: 'Hello there.', srcStart: 0, srcEnd: 2000, source: 'llm', flags: [] }],
    };
    await writeJson(p.script, script);
    return { root, p };
  }

  it('rejects a draft script with the approve hint', async () => {
    const { root } = await project('draft');
    await expect(runVoice(root)).rejects.toThrow(/not approved.*approve/s);
  });

  it.skipIf(!process.env.RUN_INTEGRATION)('synthesizes a real wav with kokoro (integration)', async () => {
    const { root, p } = await project('approved');
    const manifest = await runVoice(root);
    expect(manifest.beats).toHaveLength(1);
    expect(manifest.beats[0].durationMs).toBeGreaterThan(300);
    expect(await readJson(p.voiceManifest, VoiceManifestSchema)).toEqual(manifest);
    // models only live while a job runs: no TTS sidecar may be left behind
    expect((await runCommand('pgrep', ['-f', 'tools/tts/synth.py'])).code).toBe(1);
  }, 180_000);

  // lives here (not in the app tests) so it never runs beside the "no TTS process left behind" check above
  it.skipIf(!process.env.RUN_MODELS)('every voice offered in the app is accepted by the real speech engine', async () => {
    const { VOICES, voiceSample } = await import('../../src/app/service/media');
    for (const v of VOICES) {
      const url = await voiceSample(v.id);
      await access(new URL(url));
    }
  }, 240_000);
});
