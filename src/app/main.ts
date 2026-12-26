import { app, BaseWindow, dialog, ipcMain, shell, systemPreferences, WebContentsView } from 'electron';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureMicAccess } from '../recorder/audio';
import { ElectronAudioSource } from '../recorder/audio-electron';
import { applyRecorderSwitches, BrowserSession } from '../recorder/browserSession';
import { Recorder } from '../recorder/recorder';
import { ToneAudio } from '../recorder/toneAudio';
import { CHANNELS, EVENT_CHANNEL, METHODS, EVENT_METHOD, type JobEvent } from './api';
import { buildHandlers } from './handlers';
import { createService } from './service';
import { fakeStageFns } from './service/fakeStages';
import { RecordController } from './service/record';

applyRecorderSwitches(app);

const flag = (name: string) => process.argv.includes(name);
const value = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const smoke = flag('--smoke');
const smokeRecordUrl = value('--smoke-record');
const shotsDir = value('--screenshot-dir');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const recorderDir = join(__dirname, '..', 'recorder');

app.whenReady().then(async () => {
  const win = new BaseWindow({ width: 1500, height: 900, resizable: false, title: 'AI Editor' });
  const content = win.getContentBounds();

  const ui = new WebContentsView({ webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, backgroundThrottling: false } });
  win.contentView.addChildView(ui);
  ui.setBounds({ x: 0, y: 0, width: content.width, height: content.height });

  const fakeAudio = !!process.env.AI_EDITOR_FAKE_AUDIO;
  const fakeStages = !!process.env.AI_EDITOR_FAKE_STAGES || !!smokeRecordUrl;
  const projectsDir = process.env.AI_EDITOR_PROJECTS ?? join(app.getPath('userData'), 'projects');
  await mkdir(projectsDir, { recursive: true });

  const service = createService({
    projectsDir,
    fns: fakeStages ? fakeStageFns() : undefined,
    emit: (e: JobEvent) => ui.webContents.send(EVENT_CHANNEL, e),
    chooseDest: async (defaultName) => {
      const r = await dialog.showSaveDialog(win as never, { defaultPath: join(app.getPath('videos'), defaultName), filters: [{ name: 'MP4 video', extensions: ['mp4'] }] });
      return r.canceled || !r.filePath ? null : r.filePath;
    },
  });

  // the recording browser is a native view laid over the Record screen; it is built the first time that screen reports where it is
  const record = new RecordController({
    removeDir: (path) => rm(path, { recursive: true, force: true }),
    createPorts: (bounds) => {
      const session = new BrowserSession(win, { preloadPath: join(recorderDir, 'page-script.cjs'), bounds });
      const recorder = new Recorder({
        baseDir: projectsDir,
        frames: session,
        events: session,
        nav: session,
        audio: fakeAudio
          ? new ToneAudio()
          : new ElectronAudioSource({ preloadPath: join(recorderDir, 'audio-preload.cjs'), htmlPath: join(recorderDir, 'audio.html') }),
        micAccess: fakeAudio ? async () => ({ ok: true }) : () => ensureMicAccess(systemPreferences),
        config: { viewport: session.viewport },
      });
      return {
        recorder,
        browser: {
          viewport: session.viewport,
          loadURL: (u) => session.loadURL(u),
          goBack: () => session.goBack(),
          goForward: () => session.goForward(),
          reload: () => session.reload(),
          // the recorded picture is the view at 1:1, so it keeps its original size wherever the screen puts it
          show: (r) => {
            session.view.setVisible(true);
            session.view.setBounds({ x: r.x, y: r.y, width: session.viewport.width, height: session.viewport.height });
          },
          hide: () => session.view.setVisible(false),
          onNotice: (cb) => session.onNotice((n) => cb(n.message)),
        },
      };
    },
  });

  const handlers = buildHandlers({ service, record, reveal: (path) => shell.showItemInFolder(path) });
  for (const path of METHODS) {
    if (path === EVENT_METHOD) continue;
    const h = handlers[path as keyof typeof handlers];
    ipcMain.handle(CHANNELS[path], (_e, ...args) => h(...args));
  }

  // closing the window mid-recording keeps what was captured: wait for the writers before the window goes away
  let closing = false;
  win.on('close', (e) => {
    if (closing || !record.recording) return;
    e.preventDefault();
    closing = true;
    void record.shutdown().finally(() => win.close());
  });
  app.on('window-all-closed', () => app.quit());
  // the page calls the api as soon as it loads, so it may only load after every handler is registered
  await ui.webContents.loadFile(join(__dirname, 'index.html'));

  if (!smoke && !smokeRecordUrl) return;

  // ---- test modes: drive the real UI, save screenshots, print one result line ----
  const ev = <T>(js: string): Promise<T> => ui.webContents.executeJavaScript(js);
  const shot = async (name: string) => {
    if (!shotsDir) return;
    await mkdir(shotsDir, { recursive: true });
    // a window that has only just been shown cannot be captured until it has painted once
    for (let attempt = 1; attempt <= 12; attempt++) {
      try {
        await writeFile(join(shotsDir, `${name}.png`), (await ui.webContents.capturePage()).toPNG());
        break;
      } catch (e) {
        if (attempt === 12) console.error(`ui screenshot failed: ${(e as Error).message}`);
        await sleep(250);
      }
    }
  };
  const until = async (js: string, tries = 100) => {
    for (let i = 0; i < tries; i++) {
      if (await ev<boolean>(`!!(${js})`)) return true;
      await sleep(100);
    }
    return false;
  };
  const helpers = `
    window.__click = (text) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === text); if (!b) return false; b.click(); return true; };
    window.__fill = (label, v) => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.startsWith(label)); const i = l && l.querySelector('input'); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v); i.dispatchEvent(new Event('input', { bubbles: true })); return true; };
    true`;

  win.show();
  app.focus({ steal: true });
  await sleep(500);
  const result: Record<string, unknown> = {};
  result.uiTitle = await ev<string>('document.title');
  result.status = await ev('window.api.record.status()');
  result.heading = await ev<string>(`(document.querySelector('h1') || {}).textContent || ''`);
  await shot('idle');
  if (smokeRecordUrl) {
    await ev(helpers);
    await ev(`window.__click('New recording')`);
    if (!(await until(`document.querySelector('[aria-label="Page address"]')`))) throw new Error('the Record screen did not open');
    await sleep(500); // let the browser view appear
    await ev(`window.__fill('Project name', 'Smoke test')`);
    await ev(`window.__fill('Address', ${JSON.stringify(smokeRecordUrl)})`);
    await ev(`window.__click('Start recording')`);
    if (!(await until(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('Stop'))`, 150))) throw new Error('recording did not start');
    await sleep(2500);
    await shot('recording');
    result.recordingStatus = await ev('window.api.record.status()');
    await ev(`window.__click('Stop & create clip')`);
    await until(`![...document.querySelectorAll('button')].some((b) => b.textContent.includes('Stop'))`, 150);
    await sleep(500);
    await shot('done');
    const list = await ev<{ root: string }[]>('window.api.projects.list()');
    result.root = list[0]?.root ?? null;
    result.bodyText = await ev<string>('document.body.innerText');
  }
  console.log('SMOKE ' + JSON.stringify(result));
  app.exit(0);
}).catch((e) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  app.exit(1);
});
