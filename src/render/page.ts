import { frameState, frameUrl, outputSize, srcMsAt, totalFrames, type FrameState, type RenderJob } from '../core/compositor';
import { chooseSource, planDomUse, sessionAt, viewRect } from '../core/domSelect';

declare global {
  interface Window {
    renderApi: {
      getJob(): Promise<RenderJob>;
      pushFrame(bytes: ArrayBuffer): Promise<void>;
      domPreflight(plan: [string, number[]][], probe: { view: { x: number; y: number; w: number; h: number }; outW: number; outH: number }): Promise<string[]>;
      domFrame(req: { session: string; srcMs: number; view: { x: number; y: number; w: number; h: number }; outW: number; outH: number }): Promise<Uint8Array | null>;
      done(): Promise<void>;
      fail(message: string): Promise<void>;
    };
  }
}

const images = new Map<number, Promise<HTMLImageElement>>();

function loadFrame(job: RenderJob, index: number): Promise<HTMLImageElement> {
  let p = images.get(index);
  if (!p) {
    const img = new Image();
    img.src = frameUrl(job.framesDir, index);
    p = img.decode().then(() => img);
    images.set(index, p);
    // keep memory bounded: drop frames far behind the current one
    for (const key of images.keys()) if (key < index - 8) images.delete(key);
  }
  return p;
}

function drawCursor(ctx: CanvasRenderingContext2D, x: number, y: number, press: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1.2 * press, 1.2 * press); // the tip stays on the point while the arrow presses in
  ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 18);
  ctx.lineTo(4.5, 14);
  ctx.lineTo(8, 21);
  ctx.lineTo(11, 19.5);
  ctx.lineTo(7.5, 13);
  ctx.lineTo(13, 13);
  ctx.closePath();
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#111111';
  ctx.lineWidth = 1.5;
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

/** Softly dims the page except the element the camera is looking at: padded, rounded and feathered. */
function drawSpotlight(ctx: CanvasRenderingContext2D, job: RenderJob, sp: NonNullable<FrameState['spotlight']>, zoom: number) {
  const { width: W, height: H } = job.viewport;
  const pad = 14;
  const w = Math.max(sp.rect.w + 2 * pad, 96);
  const h = Math.max(sp.rect.h + 2 * pad, 48);
  const x = sp.rect.x + sp.rect.w / 2 - w / 2;
  const y = sp.rect.y + sp.rect.h / 2 - h / 2;
  ctx.save();
  ctx.filter = `blur(${7 * zoom * job.outScale}px)`; // a canvas filter ignores the transform, so scale it by hand
  ctx.beginPath();
  ctx.rect(-2 * W, -2 * H, 5 * W, 5 * H);
  ctx.roundRect(x, y, w, h, 14);
  ctx.fillStyle = `rgba(8, 10, 20, ${0.38 * sp.alpha})`;
  ctx.fill('evenodd');
  ctx.restore();
}

/** Ripples and the cursor, in CSS pixels under the camera. */
function drawOverlays(ctx: CanvasRenderingContext2D, job: RenderJob, s: FrameState) {
  if (s.spotlight) drawSpotlight(ctx, job, s.spotlight, s.scale);
  for (const r of s.ripples) {
    ctx.beginPath();
    ctx.arc(r.x, r.y, 10 + 30 * r.progress, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(37, 99, 235, ${1 - r.progress})`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  if (s.cursor) drawCursor(ctx, s.cursor.x, s.cursor.y, s.press);
}

function underCamera(ctx: CanvasRenderingContext2D, job: RenderJob, s: FrameState, fn: () => void) {
  const { width: W, height: H } = job.viewport;
  ctx.save();
  ctx.scale(job.outScale, job.outScale); // all drawing is in CSS pixels
  ctx.translate(W / 2, H / 2);
  ctx.scale(s.scale, s.scale);
  ctx.translate(-s.cx, -s.cy);
  fn();
  ctx.restore();
}

async function draw(ctx: CanvasRenderingContext2D, job: RenderJob, s: FrameState, dom: Uint8Array | null) {
  const { width: W, height: H } = job.viewport;
  if (dom) {
    // the replayed page already shows exactly the camera's region at output size
    const bitmap = await createImageBitmap(new Blob([dom as BlobPart], { type: 'image/jpeg' }));
    const size = outputSize(job);
    ctx.drawImage(bitmap, 0, 0, size.width, size.height);
    bitmap.close();
    underCamera(ctx, job, s, () => drawOverlays(ctx, job, s));
    return;
  }
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W * job.outScale, H * job.outScale);
  const frame = await loadFrame(job, s.srcFrame);
  const fadeFrame = s.fade ? await loadFrame(job, s.fade.fromSrcFrame) : null;
  underCamera(ctx, job, s, () => {
    ctx.drawImage(frame, 0, 0, W, H);
    if (s.fade && fadeFrame) {
      ctx.globalAlpha = s.fade.alpha;
      ctx.drawImage(fadeFrame, 0, 0, W, H);
      ctx.globalAlpha = 1;
    }
    drawOverlays(ctx, job, s);
  });
}

async function main() {
  const job = await window.renderApi.getJob();
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const size = outputSize(job);
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d')!;
  const n = totalFrames(job);

  // zoomed shots of pages that can be replayed come from the replayed page; check those pages first
  let usable = new Set<string>();
  const plan = planDomUse(job);
  if (plan.size) {
    const probe = { view: { x: 0, y: 0, w: job.viewport.width, h: job.viewport.height }, outW: size.width, outH: size.height };
    usable = new Set(await window.renderApi.domPreflight([...plan.entries()], probe));
  }

  for (let i = 0; i < n; i++) {
    const state = frameState(job, i);
    let dom: Uint8Array | null = null;
    const srcMs = srcMsAt(job, i);
    const session = job.dom && usable.size ? sessionAt(job.dom.sessions, srcMs) : null;
    if (session && usable.has(session.id) && !state.fade) {
      const source = chooseSource({ zoomScale: state.scale, outScale: job.outScale, captureScale: job.srcScale, replayable: true, setting: job.source });
      if (source === 'dom') {
        const view = viewRect({ scale: state.scale, cx: state.cx, cy: state.cy }, job.viewport);
        dom = await window.renderApi.domFrame({ session: session.id, srcMs, view, outW: size.width, outH: size.height });
      }
    }
    await draw(ctx, job, state, dom);
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
    if (!blob) throw new Error(`could not encode frame ${i}`);
    await window.renderApi.pushFrame(await blob.arrayBuffer());
  }
  await window.renderApi.done();
}

main().catch((e) => window.renderApi.fail(String(e?.stack ?? e)));
