import { app, BaseWindow, ipcMain, shell, systemPreferences, WebContentsView } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureMicAccess } from '../recorder/audio';
import { ElectronAudioSource } from '../recorder/audio-electron';
import { applyRecorderSwitches, BrowserSession, type Notice } from '../recorder/browserSession';
import { Recorder } from '../recorder/recorder';
import { ToneAudio } from '../recorder/toneAudio';
import { IPC, type StatusReply, type StopReply } from './ipc';
import { normalizeUrl } from './url';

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

const TOOLBAR_H = 56;
const PANEL_W = 320;
const recorderDir = join(__dirname, '..', 'recorder');
const packageRoot = join(__dirname, '..', '..');

app.whenReady().then(async () => {
  const win = new BaseWindow({ width: 1500, height: 860, resizable: false, title: 'AI Editor' });
  const content = win.getContentBounds();

  const ui = new WebContentsView({ webPreferences: { preload: join(__dirname, 'preload.cjs'), contextIsolation: true, backgroundThrottling: false } });
  win.contentView.addChildView(ui);
  ui.setBounds({ x: 0, y: 0, width: content.width, height: content.height });

  // the recording browser sits on top of the UI view, in the space the UI leaves free
  const session = new BrowserSession(win, {
    preloadPath: join(recorderDir, 'page-script.cjs'),
    bounds: { x: 0, y: TOOLBAR_H, width: content.width - PANEL_W, height: content.height - TOOLBAR_H },
  });
  session.onNotice((n: Notice) => ui.webContents.send(IPC.notice, n));

  const fakeAudio = !!process.env.AI_EDITOR_FAKE_AUDIO;
  const projectsDir = process.env.AI_EDITOR_PROJECTS ?? join(app.getPath('userData'), 'projects');
  await mkdir(projectsDir, { recursive: true });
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

  ipcMain.handle(IPC.start, async (_e, opts: { url: string; name: string }) => {
    const { root } = await recorder.start({ name: opts.name || 'Recording' });
    // loading the page after start() means the very first navigation is part of the recording
    let loadError: string | null = null;
    if (opts.url.trim()) {
      try {
        await session.loadURL(normalizeUrl(opts.url));
      } catch (e) {
        // a page that fails to load must not abort a recording that is already running (a redirect also raises ERR_ABORTED)
        const msg = (e as Error).message;
        if (!/ERR_ABORTED/.test(msg)) {
          loadError = `Could not load ${normalizeUrl(opts.url)}: ${msg.replace(/^.*?ERR_/, 'ERR_')}`;
          ui.webContents.send(IPC.notice, { kind: 'load-failed', message: loadError });
        }
      }
    }
    return { root, loadError };
  });
  ipcMain.handle(IPC.stop, async (): Promise<StopReply> => {
    const { root, meta, warnings } = await recorder.stop();
    return { root, srcDurationMs: meta.srcDurationMs, warnings, command: `cd "${packageRoot}" && npm run cli -- process "${root}" --auto` };
  });
  ipcMain.handle(IPC.status, (): StatusReply => ({ ...recorder.status, viewport: session.viewport }));
  ipcMain.handle(IPC.go, (_e, url: string) => session.loadURL(normalizeUrl(url)));
  ipcMain.handle(IPC.back, () => session.goBack());
  ipcMain.handle(IPC.forward, () => session.goForward());
  ipcMain.handle(IPC.reload, () => session.reload());
  ipcMain.handle(IPC.reveal, (_e, path: string) => shell.showItemInFolder(path));

  // closing the window mid-recording keeps what was captured: wait for the writers before the window goes away
  let closing = false;
  win.on('close', (e) => {
    if (closing || !recorder.status.running) return;
    e.preventDefault();
    closing = true;
    void recorder.abort().finally(() => win.close());
  });
  app.on('window-all-closed', () => app.quit());
  // the page polls for status as soon as it loads, so it may only load after every handler is registered
  await ui.webContents.loadFile(join(__dirname, 'recorder.html'));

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
    try {
      const dbg = session.webContents.debugger;
      if (dbg.isAttached()) {
        const r = await dbg.sendCommand('Page.captureScreenshot', { format: 'png' });
        await writeFile(join(shotsDir, `${name}-page.png`), Buffer.from(r.data, 'base64'));
      } else {
        await writeFile(join(shotsDir, `${name}-page.png`), (await session.webContents.capturePage()).toPNG());
      }
    } catch (e) {
      console.error(`page screenshot failed: ${(e as Error).message}`);
    }
  };
  win.show();
  app.focus({ steal: true });
  await sleep(500);
  const result: Record<string, unknown> = {};
  result.uiTitle = await ev<string>('document.title');
  result.status = await ev('window.recorderApi.status()');
  await shot('idle');
  if (smokeRecordUrl) {
    await ev(`document.querySelector('#url').value = ${JSON.stringify(smokeRecordUrl)}; document.querySelector('#record').click();`);
    for (let i = 0; i < 50 && !(await ev<StatusReply>('window.recorderApi.status()')).running; i++) await sleep(100);
    await sleep(2500);
    await shot('recording');
    result.recordingStatus = await ev('window.recorderApi.status()');
    await ev(`document.querySelector('#record').click();`);
    for (let i = 0; i < 150 && !(await ev<string | null>(`document.querySelector('#result').dataset.root || null`)); i++) await sleep(200);
    await sleep(300);
    await shot('done');
    result.root = await ev<string | null>(`document.querySelector('#result').dataset.root || null`);
    result.resultText = await ev<string>(`document.querySelector('#result').innerText`);
  }
  console.log('SMOKE ' + JSON.stringify(result));
  app.exit(0);
}).catch((e) => {
  console.error(e instanceof Error ? (e.stack ?? e.message) : e);
  app.exit(1);
});
