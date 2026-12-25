import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFixture } from '../scripts/make-fixture';
import { probe } from '../src/lib/ffmpeg';
import { projectPaths } from '../src/project/paths';
import { readEvents, readJson } from '../src/project/store';
import { ProjectMetaSchema } from '../src/project/types';

describe.skipIf(!process.env.RUN_INTEGRATION)('makeFixture (integration)', () => {
  it('writes a valid project folder', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dp-fixture-'));
    await makeFixture(dir);
    const p = projectPaths(dir);

    const meta = await readJson(p.meta, ProjectMetaSchema);
    const video = await probe(p.video);
    expect(video).toMatchObject({ width: 1280, height: 720, videoCodec: 'h264' });
    expect(Math.abs(video.durationMs - meta.srcDurationMs)).toBeLessThanOrEqual(100);

    const mic = await probe(p.mic);
    expect(mic).toMatchObject({ audioSampleRate: 16000, audioChannels: 1, hasAudio: true });

    const events = await readEvents(p.events);
    expect(events.length).toBeGreaterThanOrEqual(9);
    expect(events.filter((e) => e.type === 'navigate')).toHaveLength(1);
  }, 120_000);
});
