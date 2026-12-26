import { spawn, type ChildProcess } from 'node:child_process';
import { DEFAULTS } from '../../config';
import type { StageFns } from '../../pipeline';

export interface OllamaDeps {
  host?: string;
  model?: string;
  fetchFn?: typeof fetch;
  spawnFn?: typeof spawn;
  /** How long to wait for a freshly started server. */
  waitMs?: number;
  pollMs?: number;
  /** Aborts the wait for a starting server, and refuses to start the work. */
  signal?: AbortSignal;
  /** Set false to run without checking that the writing model is installed (when the job is to install it). */
  requireModel?: boolean;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs `run` with a local Ollama server available. A server that is already running is left alone; one started
 * here is stopped afterwards (success or failure), so nothing stays resident between jobs.
 */
export async function withOllama<T>(run: () => Promise<T>, deps: OllamaDeps = {}): Promise<T> {
  const host = deps.host ?? DEFAULTS.ollamaHost;
  const model = deps.model ?? DEFAULTS.ollamaModel;
  const fetchFn = deps.fetchFn ?? fetch;
  const spawnFn = deps.spawnFn ?? spawn;
  const waitMs = deps.waitMs ?? 15_000;
  const pollMs = deps.pollMs ?? 250;

  const tags = async (): Promise<{ models?: { name: string }[] } | null> => {
    try {
      const r = await fetchFn(`${host}/api/tags`);
      return r.ok ? ((await r.json()) as { models?: { name: string }[] }) : null;
    } catch {
      return null;
    }
  };

  const stopIfCancelled = () => {
    if (deps.signal?.aborted) throw new Error('cancelled');
  };
  stopIfCancelled();
  let list = await tags();
  let started: ChildProcess | null = null;
  try {
    if (!list) {
      let spawnError: Error | null = null;
      started = spawnFn('ollama', ['serve'], { stdio: 'ignore' });
      started.on('error', (e) => (spawnError = e));
      const deadline = Date.now() + waitMs;
      while (!list && Date.now() < deadline) {
        await sleep(pollMs);
        stopIfCancelled();
        if (spawnError) throw new Error('Ollama is not installed. Install it from ollama.com, then try again.');
        list = await tags();
      }
      if (!list) throw new Error('Ollama did not start in time.');
    }
    const names = (list.models ?? []).map((m) => m.name);
    const installed = names.some((n) => n === model || n === `${model}:latest` || n.replace(/:latest$/, '') === model);
    if (deps.requireModel !== false && !installed) throw new Error(`The writing model is not installed. Run: ollama pull ${model}`);
    stopIfCancelled();
    return await run();
  } finally {
    started?.kill();
  }
}

/** The real stage functions with the rewrite wrapped in an Ollama server that lives only as long as the rewrite. */
export function serviceStageFns(base: StageFns, deps?: OllamaDeps): StageFns {
  return { ...base, rewrite: (root, ctx) => withOllama(() => base.rewrite(root, ctx), { ...deps, signal: ctx.signal }) };
}
