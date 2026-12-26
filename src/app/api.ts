import type { PipelineEvent } from '../engine/events';
import type { ProjectStatus } from '../projects/index';
import type { ScriptReview, TranscriptReview } from '../review/readModels';
import type { ModelId, ModelInfo } from './service/models';
import type { ToolCheck } from './service/system';
import type { GlossaryEntry, ProjectSettings, StageName, ZoomStrength } from '../project/types';

export type { ModelId, ModelInfo, ToolCheck };
export type { ProjectStatus, ScriptReview, TranscriptReview, ProjectSettings, GlossaryEntry, StageName, ZoomStrength };

export type JobKind = 'process' | 'make' | 'rerender';
export interface JobInfo {
  root: string;
  kind: JobKind;
  stage: StageName | null;
  fraction: number | null;
  detail?: string;
  state: 'running' | 'cancelling';
}
/** `jobKind` (not `kind`): the engine's `stopped-for-review` event already uses `kind` for transcript/script. */
export type JobEvent = PipelineEvent & { root: string; jobKind: JobKind };

export interface ProjectCard {
  id: string;
  root: string;
  name: string;
  createdAt: string;
  srcDurationMs: number | null;
  status: ProjectStatus;
  job: JobInfo | null;
  /** Words in doubt (transcript review) or beats needing a look (script review); null otherwise. */
  flagged: number | null;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface RecorderStatus {
  running: boolean;
  elapsedMs: number;
  counts: { clicks: number; typing: number; pages: number };
  viewport: { width: number; height: number };
  /** The last few captured moments, newest first. */
  recent: { t: number; text: string }[];
  /** The latest thing the browser wants the user to know (blocked popup, Google sign-in hint), if any. */
  notice: string | null;
}

export interface VoiceInfo {
  id: string;
  name: string;
  description: string;
}
export interface Preview {
  durationMs: number;
  lines: { id: number; text: string; startMs: number; endMs: number }[];
  zooms: { t: number; scale: number }[];
  crossfades: { t: number; durationMs: number }[];
  zoomStrength: ZoomStrength;
  sizeBytes: number | null;
  resolution: { width: number; height: number };
  fps: number;
}

/** Progress of a model download, pushed to the window as it happens. */
export type ModelEvent =
  | { type: 'model-progress'; id: ModelId; done: number; total: number }
  | { type: 'model-done'; id: ModelId }
  | { type: 'model-paused'; id: ModelId }
  | { type: 'model-error'; id: ModelId; message: string };

export interface Api {
  projects: {
    list(): Promise<ProjectCard[]>;
    reveal(root: string): Promise<void>;
    recover(root: string): Promise<void>;
  };
  record: {
    start(opts: { name: string; url: string }): Promise<{ root: string; loadError: string | null }>;
    stop(): Promise<{ root: string; srcDurationMs: number; warnings: string[] }>;
    discard(): Promise<void>;
    status(): Promise<RecorderStatus>;
    go(url: string): Promise<void>;
    back(): Promise<void>;
    forward(): Promise<void>;
    reload(): Promise<void>;
    /** Where the recording browser sits (window coordinates); null hides it. */
    setViewBounds(r: Rect | null): Promise<void>;
  };
  jobs: {
    process(root: string): Promise<void>;
    makeClip(root: string): Promise<void>;
    rewriteAgain(root: string): Promise<void>;
    rerender(root: string): Promise<void>;
    cancel(root: string): Promise<boolean>;
    current(): Promise<JobInfo | null>;
    /** How the most recent job for this project ended (error, cancelled, done, stopped-for-review), or null. */
    last(root: string): Promise<JobEvent | null>;
    onEvent(cb: (e: JobEvent) => void): () => void;
  };
  transcript: {
    get(root: string): Promise<TranscriptReview>;
    fixWord(root: string, wordIndex: number, text: string, similar: boolean): Promise<TranscriptReview>;
    setLineText(root: string, lineId: number, text: string): Promise<TranscriptReview>;
    addTerm(root: string, entry: GlossaryEntry): Promise<GlossaryEntry[]>;
    removeTerm(root: string, term: string): Promise<GlossaryEntry[]>;
    audioUrl(root: string): Promise<string>;
  };
  script: {
    get(root: string): Promise<ScriptReview>;
    editBeat(root: string, id: number, text: string): Promise<ScriptReview>;
    restore(root: string, id: number): Promise<ScriptReview>;
    approve(root: string): Promise<void>;
  };
  settings: {
    get(root: string): Promise<ProjectSettings>;
    set(root: string, patch: ProjectSettings): Promise<ProjectSettings>;
    voices(): Promise<VoiceInfo[]>;
    voiceSample(voice: string): Promise<string>;
  };
  models: {
    status(): Promise<ModelInfo[]>;
    /** Starts (or resumes) a download and returns at once; progress arrives through `onProgress`. */
    download(id: ModelId): Promise<void>;
    pause(id: ModelId): Promise<void>;
    remove(id: ModelId): Promise<void>;
    onProgress(cb: (e: ModelEvent) => void): () => void;
  };
  system: { check(): Promise<ToolCheck[]> };
  preview: { get(root: string): Promise<Preview> };
  media: {
    export(root: string): Promise<{ saved: string } | { cancelled: true }>;
    finalUrl(root: string): Promise<string>;
  };
}

type Group = keyof Api;
export type ApiPath = { [G in Group]: `${G}.${Extract<keyof Api[G], string>}` }[Group];

/** One entry per Api method. The type makes a missing or extra method a compile error. */
const TABLE: Record<ApiPath, null> = {
  'projects.list': null, 'projects.reveal': null, 'projects.recover': null,
  'record.start': null, 'record.stop': null, 'record.discard': null, 'record.status': null,
  'record.go': null, 'record.back': null, 'record.forward': null, 'record.reload': null, 'record.setViewBounds': null,
  'jobs.process': null, 'jobs.makeClip': null, 'jobs.rewriteAgain': null, 'jobs.rerender': null,
  'jobs.cancel': null, 'jobs.current': null, 'jobs.last': null, 'jobs.onEvent': null,
  'transcript.get': null, 'transcript.fixWord': null, 'transcript.setLineText': null,
  'transcript.addTerm': null, 'transcript.removeTerm': null, 'transcript.audioUrl': null,
  'script.get': null, 'script.editBeat': null, 'script.restore': null, 'script.approve': null,
  'settings.get': null, 'settings.set': null, 'settings.voices': null, 'settings.voiceSample': null,
  'models.status': null, 'models.download': null, 'models.pause': null, 'models.remove': null, 'models.onProgress': null,
  'system.check': null,
  'preview.get': null, 'media.export': null, 'media.finalUrl': null,
};
export const METHODS = Object.keys(TABLE) as ApiPath[];

/** The methods that are subscriptions instead of requests, with the channel each listens on. */
export const SUBSCRIPTIONS: Partial<Record<ApiPath, string>> = { 'jobs.onEvent': 'jobs:event', 'models.onProgress': 'models:event' };
export const EVENT_METHOD: ApiPath = 'jobs.onEvent';
export const EVENT_CHANNEL = 'jobs:event';
export const MODEL_CHANNEL = 'models:event';
export const CHANNELS = Object.fromEntries(METHODS.map((m) => [m, m.replace('.', ':')])) as Record<ApiPath, string>;

/** Builds the object the renderer sees as `window.api` from two primitives (so tests need no Electron). */
export function buildApi(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
  subscribe: (channel: string, cb: (e: never) => void) => () => void,
): Api {
  const api: Record<string, Record<string, unknown>> = {};
  for (const path of METHODS) {
    const [group, method] = path.split('.');
    api[group] ??= {};
    api[group][method] =
      SUBSCRIPTIONS[path]
        ? (cb: (e: never) => void) => subscribe(SUBSCRIPTIONS[path]!, cb)
        : (...args: unknown[]) =>
            invoke(CHANNELS[path], ...args).catch((e: unknown) => {
              // Electron wraps every handler error as "Error invoking remote method 'x:y': Error: <message>"
              const msg = e instanceof Error ? e.message : String(e);
              throw new Error(msg.replace(/^Error invoking remote method '[^']*': (Error: )?/, ''));
            });
  }
  return api as unknown as Api;
}
