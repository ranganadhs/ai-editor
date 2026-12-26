import { pathToFileURL } from 'node:url';
import { realStageFns } from '../../engine/stages';
import type { StageFns } from '../../pipeline';
import { projectPaths } from '../../project/paths';
import { readJson } from '../../project/store';
import { ProjectMetaSchema, ScriptSchema, TranscriptSchema, type StageName } from '../../project/types';
import { listProjects } from '../../projects/index';
import { recoverProject } from '../../recorder/recorder';
import { addGlossaryTerm, removeGlossaryTerm } from '../../review/glossary';
import { getScriptReview, getTranscriptReview } from '../../review/readModels';
import { editBeatText, restoreDropped } from '../../review/script';
import { applyWordEdit, editTranscript, replaceLineText, unsureGroups } from '../../review/transcript';
import { setProjectSettings } from '../../projects/settings';
import { getPreview } from '../../review/preview';
import { approveScript } from '../../stages/rewrite';
import { join } from 'node:path';
import { PKG_ROOT } from '../../config';
import type { Api, JobEvent, JobKind, ModelEvent, ModelId, ProjectCard } from '../api';
import { JobRunner } from './jobs';
import { exportClip, VOICES, voiceSample } from './media';
import { ModelManager } from './models';
import { findMissing, type PreflightKind } from './preflight';
import { checkSystem, type ToolCheck } from './system';
import { serviceStageFns } from './ollama';

const BUSY = 'This project is busy. Wait for it to finish or cancel it.';

/** The parts of `Api` the service implements itself (the rest needs Electron or is added by later modules). */
export interface AppService {
  projects: Pick<Api['projects'], 'list' | 'recover'>;
  jobs: Omit<Api['jobs'], 'onEvent'>;
  transcript: Api['transcript'];
  script: Api['script'];
  settings: Api['settings'];
  preview: Api['preview'];
  media: Api['media'];
  models: Omit<Api['models'], 'onProgress'>;
  system: Api['system'];
  /** True while a job runs. */
  readonly busy: boolean;
  /** Resolves when the background job (if any) has settled. */
  whenIdle(): Promise<void>;
  /** Cancels the running job (if any) and waits until it has stopped and cleaned up (models, servers, child processes). */
  shutdown(): Promise<void>;
}

export interface ServiceDeps {
  projectsDir: string;
  /** Stage implementations; defaults to the real ones with Ollama started around the rewrite. */
  fns?: StageFns;
  emit: (e: JobEvent) => void;
  /** Receives download progress for the window. */
  emitModel?: (e: ModelEvent) => void;
  /** The model manager (default: the real one, storing models under the package's models folder). */
  models?: Pick<ModelManager, 'status' | 'download' | 'remove'>;
  system?: () => Promise<ToolCheck[]>;
  /**
   * Checks that a job's models and tools exist; returns a message naming the fix, or null. Defaults to the real check
   * when the real stages run; with injected stages (tests, smoke runs) there is nothing to check.
   */
  preflight?: (kind: PreflightKind) => Promise<string | null>;
  /** Asks where to save the clip (a save dialog); null means the user cancelled. */
  chooseDest?: (defaultName: string) => Promise<string | null>;
}

export function createService(deps: ServiceDeps): AppService {
  // how the latest job for each project ended: a screen that opens after a fast failure can still show it
  const lastEnd = new Map<string, JobEvent>();
  const runner = new JobRunner({
    fns: deps.fns ?? serviceStageFns(realStageFns),
    onEvent: (e) => {
      if (e.type === 'error' || e.type === 'cancelled' || e.type === 'done' || e.type === 'stopped-for-review') lastEnd.set(e.root, e);
      deps.emit(e);
    },
  });
  let last: Promise<unknown> = Promise.resolve();
  const manager = deps.models ?? new ModelManager({ modelsDir: join(PKG_ROOT, 'models'), isBusy: () => runner.current() !== null });
  const preflight =
    deps.preflight ??
    (deps.fns ? null : async (kind: PreflightKind) => findMissing(kind, await manager.status(), await (deps.system ?? checkSystem)()));
  const guard = async (kind: PreflightKind) => {
    const missing = await preflight?.(kind);
    if (missing) throw new Error(missing);
  };
  let downloading: { id: ModelId; abort: AbortController; done: Promise<void> } | null = null;

  const assertIdle = (root: string) => {
    if (runner.current()?.root === root) throw new Error(BUSY);
  };
  /** Starts a job and returns at once; progress and failure arrive as events. */
  const start = (root: string, kind: JobKind, opts: { from?: StageName; auto?: boolean; keepFinal?: boolean }) => {
    if (runner.current()) throw new Error('another job is running');
    lastEnd.delete(root);
    last = runner.run(root, kind, opts).catch(() => {}); // the error event has already been emitted
  };

  const flaggedCount = async (root: string, status: ProjectCard['status']): Promise<number | null> => {
    try {
      if (status === 'transcript-review') return (await getTranscriptReview(root)).unsureCount;
      if (status === 'script-review') {
        const s = await readJson(projectPaths(root).script, ScriptSchema);
        return s.beats.filter((b) => b.flags.length > 0 || b.source === 'fallback').length + (s.dropped?.length ?? 0);
      }
    } catch {
      /* a project we cannot read has nothing to flag */
    }
    return null;
  };

  return {
    projects: {
      async list() {
        const job = runner.current();
        return Promise.all(
          (await listProjects(deps.projectsDir)).map(async (s) => ({
            ...s,
            job: job && job.root === s.root ? job : null,
            flagged: await flaggedCount(s.root, s.status),
          })),
        );
      },
      async recover(root) {
        assertIdle(root);
        await recoverProject(root);
      },
    },
    jobs: {
      async process(root) {
        await guard('process');
        start(root, 'process', { auto: false });
      },
      async makeClip(root) {
        const script = await readJson(projectPaths(root).script, ScriptSchema).catch(() => null);
        if (script?.status !== 'approved') throw new Error('Approve the script first.');
        await guard('make');
        start(root, 'make', { from: 'voice' });
      },
      async rewriteAgain(root) {
        assertIdle(root);
        await guard('rewrite');
        // the run itself clears the old script; checking first means a refused start deletes nothing
        if (runner.current()) throw new Error('another job is running');
        start(root, 'process', { from: 'rewrite' });
      },
      async rerender(root) {
        await guard('rerender');
        // the old clip stays until the new one is complete, so a cancelled or failed re-render loses nothing
        start(root, 'rerender', { from: 'zoom', keepFinal: true });
      },
      async cancel(root) {
        return runner.cancel(root);
      },
      async current() {
        return runner.current();
      },
      async last(root) {
        return lastEnd.get(root) ?? null;
      },
    },
    transcript: {
      get: (root) => getTranscriptReview(root),
      async fixWord(root, wordIndex, text, similar) {
        assertIdle(root);
        const p = projectPaths(root);
        const current = await readJson(p.transcript, TranscriptSchema);
        const next = applyWordEdit(current, wordIndex, text, { similar });
        // the same fix again must not rewrite the file or throw away work built from it
        if (JSON.stringify(next) !== JSON.stringify(current)) await editTranscript(root, () => next);
        return getTranscriptReview(root);
      },
      async setLineText(root, lineId, text) {
        assertIdle(root);
        await editTranscript(root, (t) => replaceLineText(t, lineId, text));
        return getTranscriptReview(root);
      },
      async addTerm(root, entry) {
        assertIdle(root);
        return addGlossaryTerm(root, entry);
      },
      async removeTerm(root, term) {
        assertIdle(root);
        return removeGlossaryTerm(root, term);
      },
      async audioUrl(root) {
        return pathToFileURL(projectPaths(root).mic).href;
      },
    },
    script: {
      get: (root) => getScriptReview(root),
      async editBeat(root, id, text) {
        assertIdle(root);
        await editBeatText(root, id, text);
        return getScriptReview(root);
      },
      async restore(root, id) {
        assertIdle(root);
        await restoreDropped(root, id);
        return getScriptReview(root);
      },
      async approve(root) {
        assertIdle(root);
        await approveScript(root);
      },
    },
    settings: {
      async get(root) {
        return (await readJson(projectPaths(root).meta, ProjectMetaSchema)).settings ?? {};
      },
      async set(root, patch) {
        assertIdle(root);
        return (await setProjectSettings(root, patch, { keepFinal: true })).settings ?? {};
      },
      async voices() {
        return VOICES;
      },
      voiceSample: (voice) => voiceSample(voice),
    },
    preview: { get: (root) => getPreview(root) },
    media: {
      async finalUrl(root) {
        return pathToFileURL(projectPaths(root).final).href;
      },
      async export(root) {
        const meta = await readJson(projectPaths(root).meta, ProjectMetaSchema);
        const dest = await deps.chooseDest?.(`${(meta.name ?? 'clip').replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'clip'}.mp4`);
        if (!dest) return { cancelled: true as const };
        await exportClip(root, dest);
        return { saved: dest };
      },
    },
    get busy() {
      return runner.current() !== null || downloading !== null;
    },
    models: {
      status: () => manager.status(),
      async download(id) {
        if (downloading) throw new Error('A download is already running.');
        const abort = new AbortController();
        const emit = deps.emitModel ?? (() => {});
        let lastSent = 0;
        const done = manager
          .download(
            id,
            (d, t) => {
              // thousands of chunks arrive per second; the window needs a few updates per second
              const now = Date.now();
              if (d < t && now - lastSent < 120 && lastSent !== 0) return;
              lastSent = now;
              emit({ type: 'model-progress', id, done: d, total: t });
            },
            abort.signal,
          )
          .then(
            () => emit({ type: 'model-done', id }),
            // a pause is whatever ended because we aborted it, whatever the error says (a starting server says "cancelled")
            (e: Error) => emit(abort.signal.aborted || e.message === 'paused' ? { type: 'model-paused', id } : { type: 'model-error', id, message: e.message }),
          )
          .finally(() => void (downloading = null));
        downloading = { id, abort, done };
      },
      async pause(id) {
        if (downloading?.id === id) downloading.abort.abort();
      },
      async remove(id) {
        if (runner.current()) throw new Error('That model is in use by a running job.');
        if (downloading?.id === id) throw new Error('That model is downloading right now.');
        await manager.remove(id);
      },
    },
    system: { check: () => (deps.system ?? checkSystem)() },
    async whenIdle() {
      await last;
      await downloading?.done;
    },
    async shutdown() {
      const job = runner.current();
      if (job) runner.cancel(job.root);
      downloading?.abort.abort(); // a partial download is kept and resumes next time
      await last;
      await downloading?.done;
    },
  };
}
