import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RecEvent } from '../project/types';
import type { RecordingClock } from './clock';

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** An event as the page reports it: wall-clock time instead of recording time. */
export type RawPageEvent = DistributiveOmit<RecEvent, 't'> & {
  epochMs: number;
  /** URL of the frame that reported it; used to turn frame-relative coordinates into viewport coordinates. */
  frameUrl?: string;
};

/** Appends events to `events.jsonl` as they arrive, so an abrupt end loses at most one flush interval. */
export class EventLogWriter {
  private buffer: RecEvent[] = [];
  private accepted = 0;
  private chain: Promise<void> = Promise.resolve();
  private started = false;
  private closed = false;
  private readonly timer: NodeJS.Timeout;

  constructor(
    private readonly path: string,
    private readonly clock: RecordingClock,
    flushIntervalMs: number,
  ) {
    this.timer = setInterval(() => void this.flush(), flushIntervalMs);
    this.timer.unref?.();
  }

  get count(): number {
    return this.accepted;
  }

  add(raw: RawPageEvent): void {
    if (this.closed) return;
    const t = this.clock.rawT(raw.epochMs);
    if (t < 0) return;
    const { epochMs: _epochMs, frameUrl: _frameUrl, ...rest } = raw;
    this.buffer.push({ ...rest, t } as RecEvent);
    this.accepted++;
  }

  flush(): Promise<void> {
    const lines = this.buffer.splice(0).map((e) => JSON.stringify(e));
    this.chain = this.chain.then(async () => {
      if (!this.started) {
        await mkdir(dirname(this.path), { recursive: true });
        await writeFile(this.path, '', { flag: 'a' });
        this.started = true;
      }
      if (lines.length) await appendFile(this.path, lines.join('\n') + '\n');
    });
    return this.chain;
  }

  async close(): Promise<void> {
    if (this.closed) return this.chain;
    clearInterval(this.timer);
    await this.flush();
    this.closed = true;
  }
}
