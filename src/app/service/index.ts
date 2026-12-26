import { pathToFileURL } from 'node:url';
import { realStageFns } from '../../engine/stages';
import type { StageFns } from '../../pipeline';
import { projectPaths } from '../../project/paths';
import { readJson } from '../../project/store';
import { ProjectMetaSchema, ScriptSchema, TranscriptSchema, type StageName } from '../../project/types';
import { listProjects } from '../../projects/index';
import { recoverProject } from '../../recorder/recorder';
import { invalidateFrom } from '../../review/invalidate';
import { addGlossaryTerm, removeGlossaryTerm } from '../../review/glossary';
import { getScriptReview, getTranscriptReview } from '../../review/readModels';
import { editBeatText, restoreDropped } from '../../review/script';
import { applyWordEdit, editTranscript, replaceLineText, unsureGroups } from '../../review/transcript';
import { setProjectSettings } from '../../projects/settings';
import { getPreview } from '../../review/preview';
import { approveScript } from '../../stages/rewrite';
import type { Api, JobEvent, JobKind, ProjectCard } from '../api';
import { JobRunner } from './jobs';
import { exportClip, VOICES, voiceSample } from './media';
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
  /** Resolves when the background job (if any) has settled. Used by tests and by shutdown. */
  whenIdle(): Promise<void>;
}

export interface ServiceDeps {
  projectsDir: string;
  /** Stage implementations; defaults to the real ones with Ollama started around the rewrite. */
  fns?: StageFns;
  emit: (e: JobEvent) => void;
  /** Asks where to save the clip (a save dialog); null means the user cancelled. */
  chooseDest?: (defaultName: string) => Promise<string | null>;
}

export function createService(deps: ServiceDeps): AppService {
  const runner = new JobRunner({ fns: deps.fns ?? serviceStageFns(realStageFns), onEvent: deps.emit });
  let last: Promise<unknown> = Promise.resolve();

  const assertIdle = (root: string) => {
    if (runner.current()?.root === root) throw new Error(BUSY);
  };
  /** Starts a job and returns at once; progress and failure arrive as events. */
  const start = (root: string, kind: JobKind, opts: { from?: StageName; auto?: boolean }) => {
    if (runner.current()) throw new Error('another job is running');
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
        start(root, 'process', { auto: false });
      },
      async makeClip(root) {
        const script = await readJson(projectPaths(root).script, ScriptSchema).catch(() => null);
        if (script?.status !== 'approved') throw new Error('Approve the script first.');
        start(root, 'make', { from: 'voice' });
      },
      async rewriteAgain(root) {
        assertIdle(root);
        await invalidateFrom(root, 'rewrite');
        start(root, 'process', { from: 'rewrite' });
      },
      async rerender(root) {
        start(root, 'rerender', { from: 'zoom' });
      },
      async cancel(root) {
        return runner.cancel(root);
      },
      async current() {
        return runner.current();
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
        return (await setProjectSettings(root, patch)).settings ?? {};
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
    async whenIdle() {
      await last;
    },
  };
}
