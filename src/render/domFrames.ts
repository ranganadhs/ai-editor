import type { Box } from '../project/types';

export interface DomFrameRequest {
  session: string;
  /** Source (recording) time in ms. */
  srcMs: number;
  /** The part of the page to draw, in CSS pixels. */
  view: Box;
  /** Size of the returned image in output pixels. */
  outW: number;
  outH: number;
}

/** Turns a request into an image of the replayed page (the Electron implementation lives in electronReplay.ts). */
export interface ReplayBackend {
  capture(req: DomFrameRequest): Promise<Buffer>;
  close(): Promise<void>;
}

/**
 * Sits between the renderer and a replay backend: checks sessions before the render, reuses a frame while the camera
 * rests, retries a failing capture, and answers null (never an error) so the caller can fall back to the recorded pixels.
 */
export class DomFrameService {
  private last: { key: string; buf: Buffer } | null = null;
  /** Frames asked for, served from the replay (including reused ones), and given up on (the caller used the video instead). */
  readonly stats = { requested: 0, served: 0, fellBack: 0 };
  private readonly warned = new Set<string>();
  private readonly retries: number;
  private readonly log: (line: string) => void;

  constructor(
    private readonly backend: ReplayBackend,
    opts: { retries?: number; log?: (line: string) => void } = {},
  ) {
    this.retries = opts.retries ?? 2;
    this.log = opts.log ?? (() => {});
  }

  private warn(session: string, message: string): void {
    if (this.warned.has(session)) return;
    this.warned.add(session);
    this.log(`page session ${session}: ${message}`);
  }

  /** Test-captures sample times of each session; returns the sessions that can be used. */
  async preflight(plan: Map<string, number[]>, probe: { view: Box; outW: number; outH: number }): Promise<Set<string>> {
    const usable = new Set<string>();
    for (const [session, times] of plan) {
      try {
        for (const srcMs of times) await this.capture({ session, srcMs, ...probe }, 0);
        usable.add(session);
      } catch (e) {
        this.warn(session, `replay check failed, using the recorded video (${(e as Error).message})`);
      }
    }
    return usable;
  }

  private async capture(req: DomFrameRequest, retries: number): Promise<Buffer> {
    let error: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await this.backend.capture(req);
      } catch (e) {
        error = e;
      }
    }
    throw error;
  }

  /** The frame for a request, or null when the replay keeps failing. */
  async frame(req: DomFrameRequest): Promise<Buffer | null> {
    this.stats.requested++;
    const key = JSON.stringify([req.session, req.srcMs, req.view, req.outW, req.outH]);
    if (this.last?.key === key) {
      this.stats.served++;
      return this.last.buf;
    }
    try {
      const buf = await this.capture(req, this.retries);
      this.last = { key, buf };
      this.stats.served++;
      return buf;
    } catch (e) {
      this.stats.fellBack++;
      this.warn(req.session, `a frame could not be replayed, using the recorded video for it (${(e as Error).message})`);
      return null;
    }
  }

  async close(): Promise<void> {
    await this.backend.close();
  }
}
