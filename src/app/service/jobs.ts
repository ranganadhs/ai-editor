import type { JobEvent, JobInfo, JobKind } from '../api';
import { runPipeline, type PipelineResult, type StageFns } from '../../pipeline';
import type { StageName } from '../../project/types';

/**
 * Runs pipeline jobs one at a time and reports what is happening. Nothing here survives a restart on purpose:
 * "is a job running" is answered by this object alone, so a crash can never leave a ghost job behind.
 */
export class JobRunner {
  private active: { info: JobInfo; abort: AbortController } | null = null;

  constructor(private readonly deps: { fns: StageFns; onEvent: (e: JobEvent) => void }) {}

  current(): JobInfo | null {
    return this.active ? { ...this.active.info } : null;
  }

  cancel(root: string): boolean {
    if (!this.active || this.active.info.root !== root) return false;
    this.active.info.state = 'cancelling';
    this.active.abort.abort();
    return true;
  }

  async run(root: string, kind: JobKind, opts: { from?: StageName; auto?: boolean; keepFinal?: boolean }): Promise<PipelineResult> {
    if (this.active) throw new Error('another job is running');
    const abort = new AbortController();
    const info: JobInfo = { root, kind, stage: null, fraction: null, state: 'running' };
    this.active = { info, abort };
    let failed = false;
    try {
      return await runPipeline(root, { ...opts, signal: abort.signal }, this.deps.fns, (e) => {
        if (e.type === 'stage-start') {
          info.stage = e.stage;
          info.fraction = null;
          delete info.detail;
        }
        if (e.type === 'stage-progress') {
          info.fraction = e.fraction;
          info.detail = e.detail;
        }
        if (e.type === 'error') failed = true;
        this.deps.onEvent({ ...e, root, jobKind: kind });
      });
    } catch (e) {
      // a failure before any stage ran (an unreadable project file, say) emits nothing itself: say so, once
      if (!failed && !abort.signal.aborted) {
        this.deps.onEvent({ type: 'error', stage: info.stage ?? 'transcribe', message: e instanceof Error ? e.message : String(e), root, jobKind: kind });
      }
      throw e;
    } finally {
      this.active = null;
    }
  }
}
