import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'node:events';
import { withOllama } from '../../src/app/service/ollama';

const MODEL = 'qwen2.5:7b-instruct';

function rig(opts: { running?: boolean; models?: string[]; enoent?: boolean; neverReady?: boolean } = {}) {
  const state = { up: !!opts.running, spawned: 0, killed: 0 };
  const fetchFn = (async () => {
    if (!state.up) throw new Error('ECONNREFUSED');
    return { ok: true, json: async () => ({ models: (opts.models ?? [MODEL]).map((name) => ({ name })) }) };
  }) as unknown as typeof fetch;
  const spawnFn = (() => {
    state.spawned++;
    const child = new EventEmitter() as EventEmitter & { kill: () => void };
    child.kill = () => void state.killed++;
    if (opts.enoent) setTimeout(() => child.emit('error', Object.assign(new Error('spawn ollama ENOENT'), { code: 'ENOENT' })), 5);
    else if (!opts.neverReady) setTimeout(() => (state.up = true), 30);
    return child;
  }) as never;
  const deps = { host: 'http://x', model: MODEL, fetchFn, spawnFn, waitMs: 400, pollMs: 10 };
  return { state, deps };
}

describe('withOllama', () => {
  it('leaves a server that is already running alone (Review Focus 4)', async () => {
    const { state, deps } = rig({ running: true });
    expect(await withOllama(async () => 'ok', deps)).toBe('ok');
    expect(state).toMatchObject({ spawned: 0, killed: 0 });
  });

  it('starts a server, waits for it, and stops it after success', async () => {
    const { state, deps } = rig();
    expect(await withOllama(async () => 'ok', deps)).toBe('ok');
    expect(state).toMatchObject({ spawned: 1, killed: 1 });
  });

  it('stops the server it started even when the work throws', async () => {
    const { state, deps } = rig();
    await expect(withOllama(async () => { throw new Error('rewrite failed'); }, deps)).rejects.toThrow('rewrite failed');
    expect(state.killed).toBe(1);
  });

  it('says how to install Ollama when the program is missing', async () => {
    const { deps } = rig({ enoent: true });
    await expect(withOllama(async () => 'x', deps)).rejects.toThrow('Ollama is not installed. Install it from ollama.com, then try again.');
  });

  it('times out with a clear message and still stops what it started', async () => {
    const { state, deps } = rig({ neverReady: true });
    await expect(withOllama(async () => 'x', deps)).rejects.toThrow('Ollama did not start in time.');
    expect(state.killed).toBe(1);
  });

  it('names the fix when the model is not installed, and stops what it started', async () => {
    const { state, deps } = rig({ models: ['other:1b'] });
    await expect(withOllama(async () => 'x', deps)).rejects.toThrow(`The writing model is not installed. Run: ollama pull ${MODEL}`);
    expect(state.killed).toBe(1);
  });

  it('accepts an installed model reported with :latest', async () => {
    const { deps } = rig({ running: true, models: ['qwen2.5:7b-instruct:latest'] });
    await expect(withOllama(async () => 'ok', deps)).resolves.toBe('ok');
  });
});

describe('withOllama and cancelling', () => {
  it('stops waiting for a starting server when cancelled, says so, and stops what it started', async () => {
    const { state, deps } = rig({ neverReady: true });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 40);
    await expect(withOllama(async () => 'x', { ...deps, waitMs: 5000, signal: ac.signal })).rejects.toThrow('cancelled');
    expect(state.killed).toBe(1);
  });
  it('does not even start the work when already cancelled', async () => {
    const { deps } = rig({ running: true });
    const ac = new AbortController();
    ac.abort();
    let ran = false;
    await expect(withOllama(async () => void (ran = true), { ...deps, signal: ac.signal })).rejects.toThrow('cancelled');
    expect(ran).toBe(false);
  });
});

describe('withOllama without the model check', () => {
  it('runs even when the model is not installed yet (so it can be pulled)', async () => {
    const { deps } = rig({ running: true, models: [] });
    await expect(withOllama(async () => 'pulled', { ...deps, requireModel: false })).resolves.toBe('pulled');
  });
});
