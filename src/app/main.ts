import { app, BaseWindow, dialog, ipcMain, shell, systemPreferences, WebContentsView } from 'electron';
import { readFileSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureMicAccess } from '../recorder/audio';
import { ElectronAudioSource } from '../recorder/audio-electron';
import { applyRecorderSwitches, BrowserSession } from '../recorder/browserSession';
import { Recorder } from '../recorder/recorder';
import { ToneAudio } from '../recorder/toneAudio';
import { CHANNELS, EVENT_CHANNEL, METHODS, MODEL_CHANNEL, SUBSCRIPTIONS, type JobEvent, type ModelEvent } from './api';
import { realStageFns } from '../engine/stages';
import { runPipeline } from '../pipeline';
import type { StageName } from '../project/types';
import { buildHandlers } from './handlers';
import { withBrewPath } from './path';
import { createService } from './service';
import { fakeStageFns } from './service/fakeStages';
import { DomRecorder } from '../recorder/dom/domRecorder';
import { RecordController } from './service/record';

process.env.PATH = withBrewPath(process.env.PATH);
applyRecorderSwitches(app);

const flag = (name: string) => process.argv.includes(name);
const value = (name: string) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const smoke = flag('--smoke');
const smokeRecordUrl = value('--smoke-record');
const smokeFlow = flag('--smoke-flow');
const smokePipelineRoot = value('--smoke-pipeline');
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
  const fakeStages = !!process.env.AI_EDITOR_FAKE_STAGES || !!smokeRecordUrl || smokeFlow;
  const projectsDir = process.env.AI_EDITOR_PROJECTS ?? join(app.getPath('userData'), 'projects');
  await mkdir(projectsDir, { recursive: true });

  const service = createService({
    projectsDir,
    fns: fakeStages ? fakeStageFns() : undefined,
    // events can still arrive while the window closes: never send to a window that is gone
    emit: (e: JobEvent) => void (!ui.webContents.isDestroyed() && ui.webContents.send(EVENT_CHANNEL, e)),
    emitModel: (e: ModelEvent) => void (!ui.webContents.isDestroyed() && ui.webContents.send(MODEL_CHANNEL, e)),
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
        dom: new DomRecorder(session.cdp, { pageScript: readFileSync(join(recorderDir, 'dom-page.js'), 'utf8') }),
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

  const handlers = buildHandlers({ projectsDir, service, record, reveal: (path) => shell.showItemInFolder(path) });
  for (const path of METHODS) {
    if (path in SUBSCRIPTIONS) continue;
    const h = handlers[path as keyof typeof handlers];
    ipcMain.handle(CHANNELS[path], (e, ...args) => {
      // only our own window may call in (a page that got loaded into the recording browser must not)
      if (e.sender !== ui.webContents) throw new Error('Not allowed.');
      return h(...args);
    });
  }

  // the UI view only ever shows our own page: a dropped file or a link must not replace it
  ui.webContents.on('will-navigate', (e) => e.preventDefault());
  ui.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  // closing the window mid-recording keeps what was captured; closing mid-job cancels it and lets it clean up
  // (stops the Ollama server we started, speech and render processes) before the window goes away
  let closing = false;
  win.on('close', (e) => {
    if (closing || (!record.recording && !service.busy)) return;
    e.preventDefault();
    closing = true;
    void Promise.all([record.shutdown(), service.shutdown()]).finally(() => win.close());
  });
  app.on('window-all-closed', () => app.quit());
  // the page calls the api as soon as it loads, so it may only load after every handler is registered
  await ui.webContents.loadFile(join(__dirname, 'index.html'));

  if (smokePipelineRoot) {
    // test mode: run the real stages from inside this built app, so what the bundle can and cannot do is what gets tested
    const from = (value('--from') ?? 'transcribe') as StageName;
    try {
      const res = await runPipeline(smokePipelineRoot, { from }, realStageFns);
      console.log('SMOKE ' + JSON.stringify({ ran: res.ran }));
    } catch (e) {
      console.log('SMOKE ' + JSON.stringify({ error: (e as Error).message }));
    }
    app.exit(0);
    return;
  }

  if (!smoke && !smokeRecordUrl && !smokeFlow) return;

  // ---- test modes: drive the real UI, save screenshots, print one result line ----
  const ev = <T>(js: string): Promise<T> =>
    ui.webContents.executeJavaScript(js).catch((e: Error) => {
      throw new Error(`${e.message} — while running: ${js.trim().slice(0, 140)}`);
    });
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
  const consoleErrors: string[] = [];
  ui.webContents.on('console-message', (...args: unknown[]) => {
    // Electron passes either (event, level, message, ...) or one details object, depending on version
    const d = (args.length === 1 ? args[0] : { level: args[1], message: args[2] }) as { level?: string | number; message?: string };
    if (d.level === 'error' || d.level === 3) consoleErrors.push(String(d.message));
  });
  const helpers = `
    window.__click = (text) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === text); if (!b) return false; b.click(); return true; };
    window.__fillAria = (label, v) => { const i = document.querySelector('[aria-label="' + label + '"]'); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v); i.dispatchEvent(new Event('input', { bubbles: true })); return true; };
    window.__h1 = () => (document.querySelector('h1') || {}).textContent || '';
    window.__fill = (label, v) => { const l = [...document.querySelectorAll('label')].find((x) => x.textContent.startsWith(label)); const i = l && l.querySelector('input'); if (!i) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, v); i.dispatchEvent(new Event('input', { bubbles: true })); return true; };
    true`;

  win.show();
  app.focus({ steal: true });
  await sleep(500);
  // the app shows its first screen only after the models/tools check settles
  if (!(await until(`document.querySelector('h1')`, 300))) throw new Error('the first screen never appeared');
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
    // stopping assembles the video with ffmpeg, which is slow when the machine is busy
    await until(`!document.querySelector('[aria-label="Page address"]')`, 900); // the Record screen is left once the project is saved
    await sleep(500);
    await shot('done');
    const list = await ev<{ root: string }[]>('window.api.projects.list()');
    result.root = list[0]?.root ?? null;
    result.bodyText = await ev<string>('document.body.innerText');
  }
  if (smokeFlow) {
    // Home -> Check what we heard (fix a word) -> Check the script (approve) -> Export, through the real window
    await ev(helpers);
    const screens: { name: string; heading: string }[] = [];
    const reach = async (name: string, headingText: string, shotName: string) => {
      if (!(await until(`window.__h1() === ${JSON.stringify(headingText)}`, 200))) throw new Error(`never reached "${headingText}" (saw "${await ev<string>('window.__h1()')}")`);
      await sleep(400);
      await shot(shotName);
      screens.push({ name, heading: await ev<string>('window.__h1()') });
    };
    await reach('home', 'Projects', 'flow-1-home');
    await ev(`window.__click('Models')`);
    await reach('models', 'Models', 'flow-1b-models');
    await ev(`window.__click('Projects')`);
    await reach('home', 'Projects', 'flow-1c-home');
    if (!(await ev<boolean>(`window.__click('Check transcript')`))) throw new Error('no project is waiting for transcript review');
    await reach('heard', 'Check what we heard', 'flow-2-heard');
    await ev(`document.querySelector('[data-unsure="true"]').click()`);
    if (!(await until(`document.querySelector('[role="dialog"]')`))) throw new Error('the fix box did not open');
    await shot('flow-2b-fix');
    await ev(`window.__fillAria('Fix this word', 'customer')`);
    await ev(`window.__click('Apply')`);
    if (!(await until(`!document.querySelector('[role="dialog"]')`))) throw new Error('the fix box did not close');
    await ev(`window.__click('Looks right — write the script')`);
    await reach('script', 'Check the script', 'flow-3-script');
    await ev(`window.__click('Approve & make the clip')`);
    if (!(await until(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Export MP4')`, 300))) throw new Error('the export screen never appeared');
    await sleep(800);
    await shot('flow-4-export');
    screens.push({ name: 'export', heading: await ev<string>(`(document.querySelector('h2') || {}).textContent || ''`) });
    result.screens = screens;
    result.consoleErrors = consoleErrors;
  }
  console.log('SMOKE ' + JSON.stringify(result));
  app.exit(0);
}).catch((e) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  app.exit(1);
});
