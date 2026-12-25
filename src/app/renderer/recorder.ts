// Plain DOM for the developer window. Plan 3 replaces this with the designed React screens.
interface Api {
  start(o: { url: string; name: string }): Promise<{ root: string }>;
  stop(): Promise<{ root: string; srcDurationMs: number; command: string; warnings: string[] }>;
  status(): Promise<{ running: boolean; elapsedMs: number; counts: { clicks: number; typing: number; pages: number } }>;
  go(url: string): Promise<void>;
  back(): Promise<void>;
  forward(): Promise<void>;
  reload(): Promise<void>;
  reveal(path: string): Promise<void>;
  onNotice(cb: (n: { kind: string; message: string }) => void): void;
}
declare global {
  interface Window {
    recorderApi: Api;
  }
}

const api = window.recorderApi;
const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;
const record = $<HTMLButtonElement>('#record');
let running = false;
let busy = false;

const mmss = (ms: number) => {
  const s = Math.floor(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const notice = (text: string) => ($('#notice').textContent = text);

async function refresh() {
  const s = await api.status();
  running = s.running;
  record.textContent = busy ? 'Working…' : running ? 'Stop & create clip' : 'Record';
  record.classList.toggle('recording', running);
  $('#timer').textContent = mmss(s.elapsedMs);
  $('#counts').textContent = `${s.counts.clicks} clicks · ${s.counts.typing} typing · ${s.counts.pages} page changes`;
}

function showResult(r: { root: string; srcDurationMs: number; command: string; warnings: string[] }) {
  const box = $('#result');
  box.hidden = false;
  box.dataset.root = r.root;
  box.innerHTML = '';
  const title = document.createElement('div');
  title.textContent = `Saved ${mmss(r.srcDurationMs)} recording. To make the clip, run:`;
  const code = document.createElement('code');
  code.textContent = r.command;
  const reveal = document.createElement('button');
  reveal.textContent = 'Show in Finder';
  reveal.onclick = () => void api.reveal(r.root);
  const warn = r.warnings.map((w) => {
    const d = document.createElement('div');
    d.style.color = 'var(--warn)';
    d.textContent = w;
    return d;
  });
  box.append(title, ...warn, code, reveal);
}

record.onclick = async () => {
  if (busy) return;
  busy = true;
  notice('');
  try {
    if (!running) {
      $('#result').hidden = true;
      delete $('#result').dataset.root;
      await api.start({ url: $<HTMLInputElement>('#url').value, name: $<HTMLInputElement>('#name').value });
    } else {
      showResult(await api.stop());
    }
  } catch (e) {
    notice((e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
  } finally {
    busy = false;
    await refresh();
  }
};
$('#go').onclick = () => void api.go($<HTMLInputElement>('#url').value);
$<HTMLInputElement>('#url').onkeydown = (e) => {
  if (e.key === 'Enter') void api.go((e.target as HTMLInputElement).value);
};
$('#back').onclick = () => void api.back();
$('#forward').onclick = () => void api.forward();
$('#reload').onclick = () => void api.reload();
api.onNotice((n) => notice(n.message));
setInterval(() => void refresh(), 400);
void refresh();
export {};
