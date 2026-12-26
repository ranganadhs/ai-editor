import type { StageName } from '../project/types';

export type PipelineEvent =
  | { type: 'stage-start'; stage: StageName }
  | { type: 'stage-progress'; stage: StageName; fraction: number | null; detail?: string }
  | { type: 'stage-done'; stage: StageName; ms: number }
  | { type: 'stopped-for-review'; kind: 'transcript' | 'script'; path: string }
  | { type: 'error'; stage: StageName; message: string }
  | { type: 'done'; ran: StageName[] }
  | { type: 'cancelled' };

/** Handed to every stage so it can say how far along it is (`null` = working, amount unknown). */
export interface StageContext {
  report(fraction: number | null, detail?: string): void;
  /** Aborts when the user cancels; long-running work should stop (and kill child processes) when it fires. */
  signal: AbortSignal;
}

export type StageFn = (root: string, ctx: StageContext) => Promise<unknown>;
