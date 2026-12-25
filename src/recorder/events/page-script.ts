// Preload that runs in the embedded page (and its sub-frames). It only wires DOM events to the
// pure helpers in describe.ts / tracking.ts and reports them to the main process.
import { ipcRenderer } from 'electron';
import { describeTarget } from './describe';
import { MoveThrottle, ScrollAggregator, TypingTracker } from './tracking';

const now = () => performance.timeOrigin + performance.now();
const frameUrl = location.href;
const send = (e: Record<string, unknown>) => ipcRenderer.send('rec:event', { ...e, frameUrl });

const move = new MoveThrottle();
const typing = new TypingTracker();
const scroll = new ScrollAggregator();
const scrollPos = new WeakMap<object, number>();

const emitTracked = (events: { t: number; [k: string]: unknown }[]) =>
  events.forEach(({ t, ...rest }) => send({ ...rest, epochMs: t }));

const INTERACTIVE = 'button, a, [role=button], input, select, textarea, label, summary';
const isEditable = (el: Element) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el as HTMLElement).isContentEditable;

addEventListener(
  'click',
  (e) => {
    const raw = e.target as Element | null;
    if (!raw || !raw.closest) return;
    const el = raw.closest(INTERACTIVE) ?? raw;
    send({ epochMs: now(), type: 'click', x: e.clientX, y: e.clientY, ...describeTarget(el) });
  },
  true,
);

addEventListener(
  'mousemove',
  (e) => {
    const t = now();
    if (move.accept(t, e.clientX, e.clientY)) send({ epochMs: t, type: 'move', x: e.clientX, y: e.clientY });
  },
  true,
);

addEventListener(
  'input',
  (e) => {
    const el = e.target as Element | null;
    if (!el || !isEditable(el)) return;
    emitTracked(typing.onInput(now(), describeTarget(el)) as never);
  },
  true,
);

addEventListener('focusout', () => emitTracked(typing.onBlur(now()) as never), true);

addEventListener(
  'scroll',
  (e) => {
    const target = (e.target === document ? document.scrollingElement : e.target) as Element | null;
    if (!target) return;
    const y = target.scrollTop;
    const dy = y - (scrollPos.get(target) ?? 0);
    scrollPos.set(target, y);
    if (dy === 0) return;
    const out = scroll.onScroll(now(), dy);
    if (out) emitTracked([out as never]);
  },
  { capture: true, passive: true },
);

setInterval(() => {
  const t = now();
  emitTracked(typing.tick(t) as never);
  const s = scroll.flush(t);
  if (s) emitTracked([s as never]);
}, 300);
