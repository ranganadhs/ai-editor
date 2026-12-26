import { describe, expect, it } from 'vitest';
import { buildApi, CHANNELS, EVENT_CHANNEL, METHODS, type JobEvent } from '../../src/app/api';
import { fakeApi } from './fakeApi';

describe('api contract', () => {
  it('gives every method a unique group:method channel', () => {
    const channels = METHODS.map((m) => CHANNELS[m]);
    expect(new Set(channels).size).toBe(METHODS.length);
    expect(CHANNELS['transcript.fixWord']).toBe('transcript:fixWord');
  });

  it('buildApi exposes exactly the methods, each calling its channel', async () => {
    const calls: unknown[][] = [];
    const api = buildApi(async (...a) => (calls.push(a), 'r'), () => () => {});
    const paths = Object.entries(api).flatMap(([g, ms]) => Object.keys(ms).map((m) => `${g}.${m}`));
    expect(paths.sort()).toEqual([...METHODS].sort());
    await api.projects.reveal('/x');
    expect(calls).toEqual([['projects:reveal', '/x']]);
  });

  it('onEvent subscribes on the event channel and returns the unsubscribe', () => {
    let subscribed = '';
    let off = false;
    const api = buildApi(async () => undefined, (ch) => ((subscribed = ch), () => void (off = true)));
    const un = api.jobs.onEvent((_e: JobEvent) => {});
    expect(subscribed).toBe(EVENT_CHANNEL);
    un();
    expect(off).toBe(true);
  });
});

describe('model events', () => {
  it('models.onProgress subscribes on its own channel', () => {
    let subscribed = '';
    const api = buildApi(async () => undefined, (ch) => ((subscribed = ch), () => {}));
    api.models.onProgress(() => {});
    expect(subscribed).toBe('models:event');
    api.jobs.onEvent(() => {});
    expect(subscribed).toBe('jobs:event');
  });
});

describe('buildApi errors', () => {
  it("strips Electron's 'Error invoking remote method' wrapper from rejections", async () => {
    const api = buildApi(async () => { throw new Error("Error invoking remote method 'record:start': Error: Microphone access is turned off."); }, () => () => {});
    await expect(api.record.status()).rejects.toThrow(/^Microphone access is turned off\.$/);
  });
  it('leaves other messages alone', async () => {
    const api = buildApi(async () => { throw new Error('plain'); }, () => () => {});
    await expect(api.record.status()).rejects.toThrow(/^plain$/);
  });
});

describe('fakeApi', () => {
  it('rejects unfaked calls by name and honours overrides', async () => {
    await expect(fakeApi().projects.list()).rejects.toThrow('not faked: projects.list');
    expect(await fakeApi({ projects: { list: async () => [] } }).projects.list()).toEqual([]);
  });
});
