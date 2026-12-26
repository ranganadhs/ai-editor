import { describe, expect, it } from 'vitest';
import { runCommand } from '../../src/lib/exec';

describe('runCommand onStderr', () => {
  it('delivers stderr chunks while the process is still running', async () => {
    const chunks: { text: string; at: number }[] = [];
    const t0 = Date.now();
    const r = await runCommand('sh', ['-c', 'echo first >&2; sleep 0.4; echo second >&2'], {
      onStderr: (c) => chunks.push({ text: c, at: Date.now() - t0 }),
    });
    expect(r.code).toBe(0);
    expect(chunks.map((c) => c.text).join('')).toBe('first\nsecond\n');
    // streamed, not buffered to the end: the two lines arrived as separate chunks, the first well before the last
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0].at).toBeLessThan(chunks[chunks.length - 1].at);
    expect(r.stderr).toBe('first\nsecond\n'); // still collected as before
  });

  it('still works without a listener', async () => {
    expect((await runCommand('sh', ['-c', 'echo hi'])).stdout).toBe('hi\n');
  });
});
