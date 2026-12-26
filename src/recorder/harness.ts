// Electron entry used by the end-to-end tests: records a scripted scenario in a real window and prints the result.
import { app, BaseWindow } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyRecorderSwitches, BrowserSession, type Notice } from './browserSession';
import { ElectronAudioSource } from './audio-electron';
import { DomRecorder } from './dom/domRecorder';
import { startDemoServers } from './fixtureServer';
import { Recorder } from './recorder';
import { ToneAudio } from './toneAudio';

const arg = (name: string): string => {
  const i = process.argv.indexOf(name);
  if (i < 0 || !process.argv[i + 1]) throw new Error(`missing ${name}`);
  return process.argv[i + 1];
};
const scenario = arg('--scenario');
const out = arg('--out');
const fixtures = arg('--fixtures');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const log = (m: string) => process.env.HARNESS_DEBUG && console.error(`[harness ${Date.now() % 100000}] ${m}`);

applyRecorderSwitches(app);
const realMic = scenario === 'realmic';
if (realMic) {
  // Chromium's built-in fake microphone: exercises the real MediaRecorder path without a person
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}
app.dock?.hide();
const watchdogMs = scenario.startsWith('demo-') || scenario.startsWith('shadcn-') ? 240_000 : 90_000;
setTimeout(() => {
  console.error(`harness watchdog: scenario took longer than ${watchdogMs / 1000} s`);
  app.exit(2);
}, watchdogMs).unref();

app
  .whenReady()
  .then(async () => {
    const win = new BaseWindow({ width: 1300, height: 800 });
    const session = new BrowserSession(win, {
      preloadPath: join(__dirname, 'page-script.cjs'),
      bounds: { x: 0, y: 0, width: 1280, height: 720 },
    });
    const viewport = session.viewport;
    const notices: Notice[] = [];
    session.onNotice((n) => notices.push(n));
    const makeRecorder = () =>
      new Recorder({
        baseDir: out,
        frames: session,
        events: session,
        nav: session,
        dom: new DomRecorder(session.cdp, { pageScript: readFileSync(join(__dirname, 'dom-page.js'), 'utf8') }),
        audio: realMic
          ? new ElectronAudioSource({ preloadPath: join(__dirname, 'audio-preload.cjs'), htmlPath: join(__dirname, 'audio.html') })
          : new ToneAudio(),
        config: { viewport, keepRawFrames: scenario === 'twice' },
      });
    const recorder = makeRecorder();
    win.show();
    app.focus({ steal: true });

    const wc = session.webContents;
    const dbg = wc.debugger;
    const s = session.scale;
    const url = (name: string) => pathToFileURL(join(fixtures, name)).href;
    const evalJs = <T>(js: string): Promise<T> => wc.executeJavaScript(js);
    const mouse = (type: string, x: number, y: number) =>
      dbg.sendCommand('Input.dispatchMouseEvent', { type, x: x * s, y: y * s, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0 });
    const moveTo = async (x: number, y: number) => {
      for (let i = 1; i <= 6; i++) {
        await mouse('mouseMoved', 20 + ((x - 20) * i) / 6, 20 + ((y - 20) * i) / 6);
        await sleep(45);
      }
    };
    const click = async (x: number, y: number) => {
      await moveTo(x, y);
      await mouse('mousePressed', x, y);
      await mouse('mouseReleased', x, y);
      await sleep(120);
    };
    const wheel = (x: number, y: number, dy: number) =>
      dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x * s, y: y * s, deltaX: 0, deltaY: dy });
    const rectOf = (selector: string) =>
      evalJs<{ x: number; y: number; width: number; height: number }>(
        `(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height}})()`,
      );

    const page: Record<string, unknown> = {};

    if (scenario === 'twice') {
      // two recordings in one app session must not interfere with each other
      const roots: string[] = [];
      await session.loadURL(url('page-a.html'));
      for (let take = 1; take <= 2; take++) {
        const rec = makeRecorder();
        await rec.start({ name: `take${take}` });
        for (let i = 0; i < 6; i++) {
          await wheel(600, 500, 120);
          await sleep(150);
        }
        roots.push((await rec.stop()).root);
        await evalJs('window.scrollTo(0,0)');
        await sleep(300);
      }
      session.dispose();
      console.log('RESULT ' + JSON.stringify({ root: roots[0], elapsedMs: 0, notices, page: { roots } }));
      app.exit(0);
      return;
    }

    const t0 = Date.now();
    log('starting recorder');
    await recorder.start({ name: scenario });
    log('recorder started');

    if (scenario === 'basic') {
      await session.loadURL(url('page-a.html'));
      await sleep(600);
      page.buttonRect = await rectOf('#go');
      await click(200, 130);
      await click(250, 220);
      await dbg.sendCommand('Input.insertText', { text: 'Acme' });
      await sleep(200);
      await dbg.sendCommand('Input.insertText', { text: ' Corp' });
      await sleep(1900);
      for (let i = 0; i < 3; i++) {
        await wheel(600, 500, 200);
        await sleep(160);
      }
      await sleep(300);
      await evalJs('window.scrollTo(0,0)');
      await sleep(400);
      await click(130, 311);
      await sleep(1200);
    } else if (scenario === 'demo-flow') {
      // sign in, walk every page of the demo app, and use its controls: the broadest real-world scenario
      const demo = await startDemoServers(join(fixtures, 'demo-app'));
      const go = (path: string) => `${demo.appOrigin}/${path}`;
      const marks: { name: string; epochMs: number }[] = [];
      const mark = (name: string) => {
        marks.push({ name, epochMs: Date.now() });
        log(`mark ${name}`);
      };
      const rectCenter = async (sel: string) => {
        const r = await rectOf(sel);
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      };
      const clickSel = async (sel: string) => {
        const c = await rectCenter(sel);
        await click(c.x, c.y);
      };
      const hoverSel = async (sel: string) => {
        const c = await rectCenter(sel);
        await moveTo(c.x, c.y);
      };
      const typeSel = async (sel: string, text: string) => {
        await clickSel(sel);
        await dbg.sendCommand('Input.insertText', { text });
        await sleep(200);
      };
      const arrived = async (fragment: string) => {
        for (let i = 0; i < 60 && !wc.getURL().includes(fragment); i++) await sleep(100);
        await sleep(250);
      };
      try {
        await session.loadURL(go('index.html'));
        await sleep(700);
        mark('login-shown');
        await clickSel('#signin'); // empty form: both validation messages appear
        await sleep(400);
        mark('login-errors');
        await typeSel('#email', 'priya.sharma@acme.test');
        await typeSel('#password', 'S3cretPassw0rd!');
        await clickSel('#remember');
        mark('login-filled');
        await clickSel('#signin');
        await arrived('dashboard.html');
        mark('dashboard-skeleton'); // content is still loading
        await sleep(2600);
        mark('dashboard-loaded');
        await hoverSel('.kpi:nth-child(2)');
        await sleep(300);
        await clickSel('#bell');
        await sleep(400);
        mark('notifications-open');
        await clickSel('h1.page-title'); // click elsewhere to close the dropdown
        await sleep(300);
        await clickSel('a[href="students.html"]');
        await arrived('students.html');
        mark('students-skeleton');
        await sleep(2000);
        mark('table-loaded');
        await typeSel('#search', 'an');
        await sleep(300);
        mark('table-filtered');
        await clickSel('#sort-name');
        await sleep(300);
        await clickSel('#next'); // pushState route change, no new document
        await sleep(300);
        mark('table-page2');
        await clickSel('#add-student');
        await sleep(400);
        mark('modal-open');
        await typeSel('#s-name', 'Rahul Verma');
        await typeSel('#s-email', 'rahul.verma@acme.test');
        await evalJs(`(()=>{const s=document.getElementById('s-course');s.value='me';s.dispatchEvent(new Event('change',{bubbles:true}))})()`);
        await clickSel('#r-host');
        await sleep(200);
        mark('modal-filled');
        await clickSel('#save-student');
        await sleep(500);
        mark('toast-shown');
        await sleep(1800);
        mark('after-save');
        await clickSel('a[href="analytics.html"]');
        await arrived('analytics.html');
        await sleep(1000);
        mark('analytics');
        await clickSel('a[href="settings.html"]');
        await arrived('settings.html');
        await sleep(500);
        await clickSel('#tab-notifications');
        await sleep(300);
        await clickSel('#toggle-email');
        await sleep(300);
        await clickSel('#tab-security');
        await sleep(300);
        await clickSel('#acc-1');
        await sleep(400);
        mark('settings-done');
        await clickSel('a[href="help.html"]');
        await arrived('help.html');
        await sleep(2200);
        mark('help');
      } finally {
        page.marks = marks;
        page.origins = { app: demo.appOrigin, widget: demo.widgetOrigin };
        await demo.close();
      }
    } else if (scenario === 'shadcn-flow') {
      // a real, public, heavy site: its authentication and dashboard examples (needs the network)
      const marks: { name: string; epochMs: number }[] = [];
      const mark = (name: string) => marks.push({ name, epochMs: Date.now() });
      await session.loadURL('https://ui.shadcn.com/examples/authentication');
      await sleep(4000);
      mark('auth-shown');
      const email = await evalJs<boolean>(`!!document.querySelector('input[type=email], input[name=email], input#email')`);
      if (email) {
        const r = await rectOf('input[type=email], input[name=email], input#email');
        await click(r.x + r.width / 2, r.y + r.height / 2);
        await dbg.sendCommand('Input.insertText', { text: 'm@example.com' });
        await sleep(500);
      }
      mark('auth-typed');
      await session.loadURL('https://ui.shadcn.com/examples/dashboard');
      await sleep(5000);
      mark('dashboard-shown');
      for (let i = 0; i < 3; i++) {
        await wheel(700, 400, 250);
        await sleep(250);
      }
      await sleep(800);
      mark('dashboard-scrolled');
      page.marks = marks;
    } else if (scenario === 'dom-late') {
      // a canvas that appears 2.5 s after the page opened and is removed 1.8 s later: only a check made in between sees it
      const demo = await startDemoServers(join(fixtures, 'demo-app'));
      try {
        await session.loadURL(`${demo.appOrigin}/late.html`);
        await sleep(6500);
      } finally {
        await demo.close();
      }
    } else if (scenario === 'dom-blank') {
      await sleep(1500);
    } else if (scenario === 'dom-nav') {
      await session.loadURL(url('page-a.html'));
      await sleep(1500);
      await session.loadURL(url('page-b.html'));
      await sleep(1500);
    } else if (scenario === 'dom-spa') {
      await session.loadURL(url('page-spa.html'));
      await sleep(900);
      await click(180, 125); // runs history.pushState: no new document
      await sleep(1200);
    } else if (scenario === 'static') {
      await session.loadURL(url('page-a.html'));
      await sleep(3000);
    } else if (scenario === 'popup') {
      await session.loadURL(url('page-popup.html'));
      await sleep(600);
      await click(210, 112);
      await sleep(1500);
    } else if (scenario === 'mic') {
      await session.loadURL(url('page-mic.html'));
      for (let i = 0; i < 40 && (await evalJs<string>('document.title')) === 'waiting'; i++) await sleep(150);
      page.title = await evalJs<string>('document.title');
      await sleep(400);
    } else if (scenario === 'iframe') {
      await session.loadURL(url('page-frame.html'));
      await sleep(900);
      const f = await rectOf('#f');
      page.innerButtonRect = { x: f.x + 20, y: f.y + 30, width: 120, height: 44 };
      await click(f.x + 20 + 60, f.y + 30 + 22);
      await sleep(800);
    } else if (scenario === 'spa') {
      await session.loadURL(url('page-spa.html'));
      await sleep(600);
      await click(180, 125); // runs history.pushState: the page URL changes without a navigation
      await click(250, 220);
      await dbg.sendCommand('Input.insertText', { text: 'abc' });
      await sleep(1900);
      for (let i = 0; i < 3; i++) {
        await wheel(600, 500, 200);
        await sleep(160);
      }
      await sleep(500);
    } else if (scenario === 'blankpopup') {
      await session.loadURL(url('page-blank-popup.html'));
      await sleep(600);
      await click(200, 125);
      await sleep(1000);
      page.url = wc.getURL();
    } else if (scenario === 'realmic') {
      await session.loadURL(url('page-a.html'));
      await sleep(2600);
    } else {
      throw new Error(`unknown scenario ${scenario}`);
    }

    const elapsedMs = Date.now() - t0;
    log('stopping recorder');
    const { root } = await recorder.stop();
    log('recorder stopped');
    session.dispose();
    console.log('RESULT ' + JSON.stringify({ root, elapsedMs, notices, page }));
    app.exit(0);
  })
  .catch((e) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : e);
    app.exit(1);
  });
