import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describeMicError, ensureMicAccess, finalizeMic, micFilterArgs } from '../../src/recorder/audio';
import { runCommand } from '../../src/lib/exec';
import { probe } from '../../src/lib/ffmpeg';

const sp = (status: string, grant = true) => {
  const calls: string[] = [];
  return {
    calls,
    getMediaAccessStatus: () => status,
    askForMediaAccess: async () => {
      calls.push('ask');
      return grant;
    },
  };
};

describe('ensureMicAccess', () => {
  it('ok when granted, without asking', async () => {
    const s = sp('granted');
    expect(await ensureMicAccess(s)).toEqual({ ok: true });
    expect(s.calls).toEqual([]);
  });

  it('asks once when not-determined and returns ok on yes', async () => {
    const s = sp('not-determined', true);
    expect(await ensureMicAccess(s)).toEqual({ ok: true });
    expect(s.calls).toEqual(['ask']);
  });

  it('asking and being refused returns not ok with the settings hint', async () => {
    const r = await ensureMicAccess(sp('not-determined', false));
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toMatch(/System Settings.*Privacy & Security/s);
  });

  it('denied returns a message naming System Settings and Privacy & Security, and does not ask', async () => {
    const s = sp('denied');
    const r = await ensureMicAccess(s);
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toMatch(/System Settings.*Privacy & Security.*Microphone/s);
    expect(s.calls).toEqual([]);
  });

  it('restricted returns not ok and says why', async () => {
    const r = await ensureMicAccess(sp('restricted'));
    expect(r.ok).toBe(false);
    expect((r as { message: string }).message).toMatch(/restricted/i);
  });

  it('an unknown status is treated like not-determined and asks', async () => {
    const s = sp('unknown', true);
    expect(await ensureMicAccess(s)).toEqual({ ok: true });
    expect(s.calls).toEqual(['ask']);
  });
});

describe('describeMicError', () => {
  it('no input device says what to do', () => {
    expect(describeMicError('NotFoundError: Requested device not found')).toMatch(/No microphone was found.*System Settings → Sound → Input/s);
  });
  it('a permission error points at Privacy & Security', () => {
    expect(describeMicError('NotAllowedError: Permission denied')).toMatch(/System Settings.*Privacy & Security.*Microphone/s);
  });
  it('anything else keeps the original text', () => {
    expect(describeMicError('NotReadableError: Could not start audio source')).toBe('Could not use the microphone: NotReadableError: Could not start audio source');
  });
});

describe('micFilterArgs', () => {
  const tail = ['-ar', '16000', '-ac', '1', '-sample_fmt', 's16'];

  it('pads the start with adelay for a positive offset', () => {
    expect(micFilterArgs(500)).toEqual(['-af', 'adelay=500:all=1', ...tail]);
  });
  it('trims with -ss for a negative offset', () => {
    expect(micFilterArgs(-250)).toEqual(['-ss', '0.25', ...tail]);
  });
  it('zero offset has neither', () => {
    expect(micFilterArgs(0)).toEqual(tail);
  });
  it('rounds a fractional offset to whole milliseconds', () => {
    expect(micFilterArgs(120.6)[1]).toBe('adelay=121:all=1');
  });
});

describe.skipIf(!process.env.RUN_INTEGRATION)('finalizeMic (integration)', () => {
  async function makeWebm(): Promise<string> {
    const raw = await mkdtemp(join(tmpdir(), 'dp-mic-'));
    const r = await runCommand('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'libopus', join(raw, 'mic.webm')]);
    expect(r.code).toBe(0);
    return raw;
  }

  it('converts opus webm to a 16 kHz mono wav of about the same length', async () => {
    const raw = await makeWebm();
    await finalizeMic(raw, 0);
    const info = await probe(join(raw, 'mic.wav'));
    expect(info).toMatchObject({ audioSampleRate: 16000, audioChannels: 1, hasAudio: true });
    expect(Math.abs(info.durationMs - 2000)).toBeLessThanOrEqual(150);
  }, 60_000);

  it('a 500 ms offset makes it about 2.5 s', async () => {
    const raw = await makeWebm();
    await finalizeMic(raw, 500);
    const info = await probe(join(raw, 'mic.wav'));
    expect(Math.abs(info.durationMs - 2500)).toBeLessThanOrEqual(150);
  }, 60_000);

  it('names the missing file when there is no mic.webm', async () => {
    const raw = await mkdtemp(join(tmpdir(), 'dp-mic-'));
    await expect(finalizeMic(raw, 0)).rejects.toThrow(/mic\.webm/);
  });
});
