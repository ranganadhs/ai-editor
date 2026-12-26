import { describe, expect, it } from 'vitest';
import { access, chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createService } from '../../src/app/service';
import { exportClip, VOICES, voiceSample } from '../../src/app/service/media';
import { projectPaths } from '../../src/project/paths';
import { writeJson } from '../../src/project/store';
import type { StageFns } from '../../src/pipeline';

async function project(withClip = true) {
  const root = await mkdtemp(join(tmpdir(), 'dp-media-'));
  const p = projectPaths(root);
  await writeJson(p.meta, { version: 1, name: 'Add a customer', viewport: { width: 1280, height: 720, dpr: 1 }, fps: 30, srcDurationMs: 1, glossary: [], stages: {} });
  if (withClip) {
    await mkdir(p.outDir, { recursive: true });
    await writeFile(p.final, 'VIDEO-BYTES');
  }
  return { root, p };
}

describe('exportClip', () => {
  it('copies the clip', async () => {
    const { root } = await project();
    const dest = join(await mkdtemp(join(tmpdir(), 'dp-dest-')), 'out.mp4');
    await exportClip(root, dest);
    expect(await readFile(dest, 'utf8')).toBe('VIDEO-BYTES');
  });

  it('replaces an existing file only after the copy succeeded', async () => {
    const { root } = await project();
    const dir = await mkdtemp(join(tmpdir(), 'dp-dest-'));
    const dest = join(dir, 'out.mp4');
    await writeFile(dest, 'OLD');
    await expect(exportClip(root, dest, async () => { throw new Error('disk full'); })).rejects.toThrow('disk full');
    expect(await readFile(dest, 'utf8')).toBe('OLD');
    expect(await readdir(dir)).toEqual(['out.mp4']); // no .partial left behind (Review Focus 5)
    await exportClip(root, dest);
    expect(await readFile(dest, 'utf8')).toBe('VIDEO-BYTES');
  });

  it('a failing copy to a new path leaves nothing behind', async () => {
    const { root } = await project();
    const dir = await mkdtemp(join(tmpdir(), 'dp-dest-'));
    await expect(exportClip(root, join(dir, 'new.mp4'), async () => { throw new Error('nope'); })).rejects.toThrow('nope');
    expect(await readdir(dir)).toEqual([]);
  });

  it('says when the clip has not been made yet', async () => {
    const { root } = await project(false);
    await expect(exportClip(root, join(tmpdir(), 'x.mp4'))).rejects.toThrow('The clip has not been made yet.');
  });

  it('reports the reason when the folder is read-only', async () => {
    const { root } = await project();
    const dir = await mkdtemp(join(tmpdir(), 'dp-ro-'));
    await chmod(dir, 0o500);
    await expect(exportClip(root, join(dir, 'out.mp4'))).rejects.toThrow(/Could not save the clip: .*(EACCES|permission)/i);
    await chmod(dir, 0o700);
  });
});

describe('service media and settings', () => {
  const make = async (chooseDest: (n: string) => Promise<string | null>) => {
    const { root } = await project();
    const svc = createService({ projectsDir: tmpdir(), fns: {} as StageFns, emit: () => {}, chooseDest });
    return { root, svc };
  };

  it('a cancelled save dialog is not an error', async () => {
    const { root, svc } = await make(async () => null);
    expect(await svc.media.export(root)).toEqual({ cancelled: true });
  });

  it('suggests "<project name>.mp4" and returns where it saved', async () => {
    let asked = '';
    const dir = await mkdtemp(join(tmpdir(), 'dp-dest-'));
    const { root, svc } = await make(async (n) => ((asked = n), join(dir, n)));
    expect(await svc.media.export(root)).toEqual({ saved: join(dir, 'Add a customer.mp4') });
    expect(asked).toBe('Add a customer.mp4');
  });

  it('settings.set validates and returns the merged settings', async () => {
    const { root, svc } = await make(async () => null);
    expect(await svc.settings.set(root, { voice: 'am_adam' })).toMatchObject({ voice: 'am_adam' });
    await expect(svc.settings.set(root, { zoomStrength: 'extreme' } as never)).rejects.toThrow();
    expect((await svc.settings.get(root)).voice).toBe('am_adam');
  });

  it('finalUrl is a file url to out/final.mp4', async () => {
    const { root, svc } = await make(async () => null);
    expect(await svc.media.finalUrl(root)).toMatch(/^file:\/\/.*out\/final\.mp4$/);
  });
});

describe('VOICES', () => {
  it('lists Sarah first with a description', () => {
    expect(VOICES[0]).toMatchObject({ id: 'af_sarah', name: 'Sarah', description: 'Calm and clear · US English' });
    expect(new Set(VOICES.map((v) => v.id)).size).toBe(VOICES.length);
  });
});

describe.skipIf(!process.env.RUN_MODELS)('voices with the real speech engine', () => {
  it('every listed voice is accepted and speaks', async () => {
    for (const v of VOICES) {
      const url = await voiceSample(v.id);
      await access(new URL(url));
    }
  }, 240_000);
});
