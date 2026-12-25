/** One clock for the whole recording: milliseconds since the recording started. */
export class RecordingClock {
  private startEpochMs: number | null = null;

  constructor(private readonly skewMs = 0) {}

  start(epochMs: number): void {
    this.startEpochMs = epochMs;
  }

  get started(): boolean {
    return this.startEpochMs !== null;
  }

  /** Unclamped: negative when the moment was before the recording started. */
  rawT(epochMs: number): number {
    if (this.startEpochMs === null) throw new Error('recording clock not started');
    return epochMs - this.startEpochMs - this.skewMs;
  }

  toT(epochMs: number): number {
    return Math.max(0, this.rawT(epochMs));
  }
}
