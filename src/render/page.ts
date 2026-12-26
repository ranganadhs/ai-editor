import { frameState, frameUrl, outputSize, totalFrames, type FrameState, type RenderJob } from '../core/compositor';

declare global {
  interface Window {
    renderApi: {
      getJob(): Promise<RenderJob>;
      pushFrame(bytes: ArrayBuffer): Promise<void>;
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

function drawCursor(ctx: CanvasRenderingContext2D, x: number, y: number) {
  ctx.save();
  ctx.translate(x, y);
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

async function draw(ctx: CanvasRenderingContext2D, job: RenderJob, s: FrameState) {
  const { width: W, height: H } = job.viewport;
  ctx.save();
  ctx.scale(job.outScale, job.outScale); // all drawing below is in CSS pixels
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.scale(s.scale, s.scale);
  ctx.translate(-s.cx, -s.cy);
  ctx.drawImage(await loadFrame(job, s.srcFrame), 0, 0, W, H);
  if (s.fade) {
    ctx.globalAlpha = s.fade.alpha;
    ctx.drawImage(await loadFrame(job, s.fade.fromSrcFrame), 0, 0, W, H);
    ctx.globalAlpha = 1;
  }
  for (const r of s.ripples) {
    ctx.beginPath();
    ctx.arc(r.x, r.y, 10 + 30 * r.progress, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(37, 99, 235, ${1 - r.progress})`;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  if (s.cursor) drawCursor(ctx, s.cursor.x, s.cursor.y);
  ctx.restore();
  ctx.restore();
}

async function main() {
  const job = await window.renderApi.getJob();
  const canvas = document.getElementById('c') as HTMLCanvasElement;
  const size = outputSize(job);
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext('2d')!;
  const n = totalFrames(job);
  for (let i = 0; i < n; i++) {
    await draw(ctx, job, frameState(job, i));
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.92));
    if (!blob) throw new Error(`could not encode frame ${i}`);
    await window.renderApi.pushFrame(await blob.arrayBuffer());
  }
  await window.renderApi.done();
}

main().catch((e) => window.renderApi.fail(String(e?.stack ?? e)));
