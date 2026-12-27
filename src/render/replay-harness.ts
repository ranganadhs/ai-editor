// Electron entry used by the tests: replays a recorded project's page sessions and writes the frames it is asked for.
import { app } from 'electron';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectPaths } from '../project/paths';
import { ProjectMetaSchema } from '../project/types';
import { readDomSessions } from '../project/dom';
import type { DomFrameRequest } from './domFrames';
import { ElectronReplayBackend } from './electronReplay';

const arg = (name: string): string => {
  const i = process.argv.indexOf(name);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing ${name}`);
  return process.argv[i + 1];
};

app.dock?.hide();
app.on('window-all-closed', () => {});
setTimeout(() => {
  console.error('replay harness watchdog: took longer than 120 s');
  app.exit(2);
}, 120_000).unref();

app
  .whenReady()
  .then(async () => {
    const root = arg('--root');
    const out = arg('--out');
    const requests = JSON.parse(await readFile(arg('--requests'), 'utf8')) as (DomFrameRequest & { eval?: string; probe?: string })[];
    const p = projectPaths(root);
    const meta = ProjectMetaSchema.parse(JSON.parse(await readFile(p.meta, 'utf8')));
    const sessions = (await readDomSessions(root)) ?? [];
    const logs: string[] = [];
    const backend = new ElectronReplayBackend({ dir: p.domDir, sessions }, meta.viewport, __dirname, (l) => logs.push(l));
    await mkdir(out, { recursive: true });
    const files: (string | null)[] = [];
    const errors: (string | null)[] = [];
    const values: unknown[] = [];
    for (let i = 0; i < requests.length; i++) {
      const { eval: js, probe, ...req } = requests[i];
      try {
        if (js) await backend.evaluate(req.session, js);
        const buf = await backend.capture(req);
        const file = join(out, `${i}.jpg`);
        await writeFile(file, buf);
        files.push(file);
        errors.push(null);
        // a read taken from the replayed page at the moment that was just captured
        values.push(probe ? await backend.evaluate(req.session, probe) : null);
      } catch (e) {
        // a refused capture is an answer, not a crash: the render falls back to the recorded video for that moment
        files.push(null);
        errors.push((e as Error).message);
        values.push(null);
      }
    }
    const result = { files, errors, values, served: backend.served, blocked: backend.blocked, logs };
    await backend.close();
    console.log('RESULT ' + JSON.stringify(result));
    app.exit(0);
  })
  .catch((e) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
    app.exit(1);
  });
