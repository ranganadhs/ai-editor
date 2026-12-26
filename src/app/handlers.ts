import type { Api, ApiPath } from './api';
import type { AppService } from './service';

export type HandlerMap = { [P in Exclude<ApiPath, 'jobs.onEvent'>]: (...args: any[]) => unknown };

/** Every Api request mapped to the object that answers it. The type makes a forgotten method a compile error. */
export function buildHandlers(deps: { service: AppService; record: Api['record']; reveal: (path: string) => void }): HandlerMap {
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
    'preview.get': (root: string) => s.preview.get(root),
    'media.export': (root: string) => s.media.export(root),
    'media.finalUrl': (root: string) => s.media.finalUrl(root),
  };
}
