import { dirname, isAbsolute, normalize } from 'node:path';
import type { Api, ApiPath, ModelId } from './api';
import type { AppService } from './service';

export type HandlerMap = { [P in Exclude<ApiPath, 'jobs.onEvent' | 'models.onProgress'>]: (...args: any[]) => unknown };

/** Every Api request mapped to the object that answers it. The type makes a forgotten method a compile error. */
/** Every request whose first argument is a project folder. */
const ROOT_METHODS = new Set<string>([
  'projects.recover', 'jobs.process', 'jobs.makeClip', 'jobs.rewriteAgain', 'jobs.rerender', 'jobs.cancel', 'jobs.last',
  'transcript.get', 'transcript.fixWord', 'transcript.setLineText', 'transcript.addTerm', 'transcript.removeTerm', 'transcript.audioUrl',
  'script.get', 'script.editBeat', 'script.restore', 'script.approve',
  'settings.get', 'settings.set', 'preview.get', 'media.export', 'media.finalUrl',
]);

/** A project is a folder directly inside the projects folder; nothing the window sends can point elsewhere. */
export function isProjectRoot(projectsDir: string, root: unknown): boolean {
  if (typeof root !== 'string' || !isAbsolute(root) || root.split('/').includes('..')) return false;
  return normalize(dirname(normalize(root))) === normalize(projectsDir) && normalize(root) !== normalize(projectsDir);
}

export function buildHandlers(deps: { projectsDir: string; service: AppService; record: Api['record']; reveal: (path: string) => void }): HandlerMap {
  const map = build(deps);
  for (const key of Object.keys(map) as (keyof HandlerMap)[]) {
    if (!ROOT_METHODS.has(key)) continue;
    const inner = map[key];
    map[key] = (...args: unknown[]) => {
      if (!isProjectRoot(deps.projectsDir, args[0])) throw new Error('Not a project folder.');
      return inner(...args);
    };
  }
  return map;
}

function build(deps: { service: AppService; record: Api['record']; reveal: (path: string) => void }): HandlerMap {
  const { service: s, record: r } = deps;
  return {
    'projects.list': () => s.projects.list(),
    'projects.reveal': async (root: string) => deps.reveal(root),
    'projects.recover': (root: string) => s.projects.recover(root),
    'record.start': (o: { name: string; url: string }) => r.start(o),
    'record.stop': () => r.stop(),
    'record.discard': () => r.discard(),
    'record.status': () => r.status(),
    'record.go': (u: string) => r.go(u),
    'record.back': () => r.back(),
    'record.forward': () => r.forward(),
    'record.reload': () => r.reload(),
    'record.setViewBounds': (b: Parameters<Api['record']['setViewBounds']>[0]) => r.setViewBounds(b),
    'jobs.process': (root: string) => s.jobs.process(root),
    'jobs.makeClip': (root: string) => s.jobs.makeClip(root),
    'jobs.rewriteAgain': (root: string) => s.jobs.rewriteAgain(root),
    'jobs.rerender': (root: string) => s.jobs.rerender(root),
    'jobs.cancel': (root: string) => s.jobs.cancel(root),
    'jobs.current': () => s.jobs.current(),
    'jobs.last': (root: string) => s.jobs.last(root),
    'transcript.get': (root: string) => s.transcript.get(root),
    'transcript.fixWord': (root: string, i: number, t: string, sim: boolean) => s.transcript.fixWord(root, i, t, sim),
    'transcript.setLineText': (root: string, id: number, t: string) => s.transcript.setLineText(root, id, t),
    'transcript.addTerm': (root: string, e: Parameters<Api['transcript']['addTerm']>[1]) => s.transcript.addTerm(root, e),
    'transcript.removeTerm': (root: string, term: string) => s.transcript.removeTerm(root, term),
    'transcript.audioUrl': (root: string) => s.transcript.audioUrl(root),
    'script.get': (root: string) => s.script.get(root),
    'script.editBeat': (root: string, id: number, t: string) => s.script.editBeat(root, id, t),
    'script.restore': (root: string, id: number) => s.script.restore(root, id),
    'script.approve': (root: string) => s.script.approve(root),
    'settings.get': (root: string) => s.settings.get(root),
    'settings.set': (root: string, patch: Parameters<Api['settings']['set']>[1]) => s.settings.set(root, patch),
    'settings.voices': () => s.settings.voices(),
    'settings.voiceSample': (v: string) => s.settings.voiceSample(v),
    'models.status': () => s.models.status(),
    'models.download': (id: ModelId) => s.models.download(id),
    'models.pause': (id: ModelId) => s.models.pause(id),
    'models.remove': (id: ModelId) => s.models.remove(id),
    'system.check': () => s.system.check(),
    'preview.get': (root: string) => s.preview.get(root),
    'media.export': (root: string) => s.media.export(root),
    'media.finalUrl': (root: string) => s.media.finalUrl(root),
  };
}
