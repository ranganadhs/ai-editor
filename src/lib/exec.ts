import { spawn } from 'node:child_process';

export interface RunResult {
  stdout: string;
  stderr: string;
  code: number;
}
export interface RunOptions {
  cwd?: string;
  input?: string;
  /** Called with each stderr chunk as it arrives (progress lines, for example). */
  onStderr?: (chunk: string) => void;
  /** Kills the child (SIGTERM) when aborted; the result then has code 143. */
  signal?: AbortSignal;
}

/** Runs a command; never throws on non-zero exit. A missing binary yields code 127. */
export function runCommand(cmd: string, args: string[], opts: RunOptions = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    if (opts.signal?.aborted) return resolve({ stdout: '', stderr: 'cancelled', code: 143 });
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => {
      stderr += d;
      opts.onStderr?.(String(d));
    });
    child.on('error', (err: NodeJS.ErrnoException) => {
      resolve({ stdout, stderr: err.code === 'ENOENT' ? `${cmd}: command not found` : String(err), code: 127 });
    });
    const onAbort = () => child.kill('SIGTERM');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ stdout, stderr, code: opts.signal?.aborted ? 143 : (code ?? 1) });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });
}
