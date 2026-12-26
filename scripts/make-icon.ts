import { deflateSync, crc32 } from 'node:zlib';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runCommand } from '../src/lib/exec';

const clamp = (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
/** Signed distance to a rounded rectangle centred at (cx, cy); negative inside. */
const sdRound = (x: number, y: number, cx: number, cy: number, hw: number, hh: number, r: number) => {
  const qx = Math.abs(x - cx) - (hw - r);
  const qy = Math.abs(y - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
};
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const out = Buffer.alloc(8 + data.length + 4);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body) >>> 0, 8 + data.length);
  return out;
}

/** A violet-to-cyan rounded square with a white clapperboard, as an RGBA PNG. */
export function renderIconPng(size = 1024): Buffer {
  const s = size / 1024;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    for (let x = 0; x < size; x++) {
      const px = (x + 0.5) / s;
      const py = (y + 0.5) / s;
      // the macOS icon grid: the artwork fills 824 of 1024 px
      const bg = clamp(0.5 - sdRound(px, py, 512, 512, 412, 412, 185) * s);
      const t = clamp((px + py) / 2048);
      let [r, g, b] = [lerp(0x7c, 0x22, t), lerp(0x5c, 0xd3, t), lerp(0xff, 0xee, t)];
      // clapperboard: a body and a hinged top bar, in white
      const body = clamp(0.5 - sdRound(px, py, 512, 600, 190, 140, 28) * s);
      const bar = clamp(0.5 - sdRound(px, py, 512, 400, 190, 44, 20) * s);
      const white = Math.max(body, bar);
      // three dark stripes on the top bar
      const stripe = bar * ((Math.floor((px - 322 + (py - 356) * 0.6) / 64) & 1) === 0 ? 0.0 : 0.22);
      r = lerp(r, 255, white) * (1 - stripe);
      g = lerp(g, 255, white) * (1 - stripe);
      b = lerp(b, 255, white) * (1 - stripe);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = Math.round(r);
      raw[o + 1] = Math.round(g);
      raw[o + 2] = Math.round(b);
      raw[o + 3] = Math.round(bg * 255);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8); // 8-bit RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/** Writes `<outDir>/icon.icns` (macOS only: uses sips and iconutil). */
export async function makeIcon(outDir: string): Promise<string> {
  await mkdir(outDir, { recursive: true });
  const png = join(outDir, 'icon.png');
  const set = join(outDir, 'icon.iconset');
  await rm(set, { recursive: true, force: true });
  await mkdir(set);
  await writeFile(png, renderIconPng(1024));
  const sizes: [string, number][] = [['16x16', 16], ['16x16@2x', 32], ['32x32', 32], ['32x32@2x', 64], ['128x128', 128], ['128x128@2x', 256], ['256x256', 256], ['256x256@2x', 512], ['512x512', 512], ['512x512@2x', 1024]];
  for (const [name, px] of sizes) {
    const r = await runCommand('sips', ['-z', String(px), String(px), png, '--out', join(set, `icon_${name}.png`)]);
    if (r.code !== 0) throw new Error(`sips failed: ${r.stderr.trim()}`);
  }
  const out = join(outDir, 'icon.icns');
  const r = await runCommand('iconutil', ['-c', 'icns', set, '-o', out]);
  if (r.code !== 0) throw new Error(`iconutil failed: ${r.stderr.trim()}`);
  await rm(set, { recursive: true, force: true });
  await rm(png, { force: true });
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  makeIcon(resolve(import.meta.dirname, '..', 'assets')).then(
    (p) => console.log(`icon written to ${p}`),
    (e) => {
      console.error(e);
      process.exit(1);
    },
  );
}
