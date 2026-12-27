import { appendFile, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { probe } from '../lib/ffmpeg';
import { readEvents, writeJson } from '../project/store';
import type { GlossaryEntry, ProjectMeta } from '../project/types';
import { finalizeMic, type AudioSource, type MicAccessResult } from './audio';
import type { FrameSource, PageEventSource } from './browserSession';
import type { DomCapture, DomSummary } from './dom/domRecorder';
import { attachNodesOnDisk } from './dom/nodes';
import { recoverDomSessions, readDomSummary } from './dom/recover';
import { RecordingClock } from './clock';
import { RECORDER_DEFAULTS, type RecorderConfig } from './config';
import { EventLogWriter, type RawPageEvent } from './eventLog';
import { momentText } from './events/moment';
import { assembleVideo, FrameRecorder, type FrameRef } from './frames';
import { createProjectFolder } from './projectFolder';

export interface NavigationSource {
  onNavigate(cb: (url: string, epochMs: number) => void): void;
}

export interface RecorderDeps {
  baseDir: string;
  frames: FrameSource;
  events: PageEventSource;
  nav?: NavigationSource;
  audio: AudioSource;
  /** Records the pages themselves next to the video; optional (a recording without it is pixel-only). */
  dom?: DomCapture;
  /** Checked before anything is created; the caller wires `ensureMicAccess` here. */
  micAccess?: () => Promise<MicAccessResult>;
  now?: () => number;
  config?: Partial<RecorderConfig>;
}

/** Written next to the raw files so an interrupted recording can be rebuilt. */
interface SessionFile {
  name: string;
  viewport: { width: number; height: number };
  /** Device pixels per CSS pixel of the recorded video; missing in files written before 2x capture (meaning 1). */
  dpr?: number;
  fps: number;
  glossary: GlossaryEntry[];
  clockStartEpochMs: number;
  micStartEpochMs: number | null;
}

interface Active {
  root: string;
  rawDir: string;
  clock: RecordingClock;
  startEpochMs: number;
  eventLog: EventLogWriter;
  frameRecorder: FrameRecorder;
  micChain: Promise<void>;
  session: SessionFile;
  counts: { clicks: number; typing: number; pages: number };
  recent: { t: number; text: string }[];
  dom: DomSummary | null;
  /** True while the DOM capture is running; a capture that failed never blocks the recording. */
  domOn: boolean;
  warnings: string[];
}

async function readFrames(rawDir: string): Promise<FrameRef[]> {
  let text = '';
  try {
    text = await readFile(join(rawDir, 'frames.jsonl'), 'utf8');
  } catch {
    return [];
  }
  return text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as FrameRef);
}

const DOM_WARNING =
  'The page itself could not be recorded, so zoomed shots will use the screen recording. The clip is otherwise unaffected.';
const NO_AUDIO_WARNING =
  'No microphone audio was captured, so there is nothing to turn into narration. Check your microphone and record again.';

type Finished = { root: string; meta: ProjectMeta; warnings: string[] };

async function finishProject(
  root: string,
  opts: { endMs?: number; session: SessionFile; keepRawFrames?: boolean; dom?: DomSummary | null; warnings?: string[] },
): Promise<Finished> {
  const rawDir = join(root, 'raw');
  const { session } = opts;
  const warnings: string[] = [...(opts.warnings ?? [])];
  const frames = await readFrames(rawDir);

  // the microphone goes first: when recovering, its length decides how long the video must be
  let micMs = 0;
  const mic = await stat(join(rawDir, 'mic.webm')).catch(() => null);
  if (mic && mic.size > 0) {
    const offset = session.micStartEpochMs !== null ? session.micStartEpochMs - session.clockStartEpochMs : 0;
    await finalizeMic(rawDir, offset);
    micMs = (await probe(join(rawDir, 'mic.wav'))).durationMs;
  } else {
    warnings.push(NO_AUDIO_WARNING);
  }

  let endMs = opts.endMs;
  if (endMs === undefined) {
    const events = await readEvents(join(rawDir, 'events.jsonl')).catch(() => []);
    const lastEventT = events.reduce((m, e) => Math.max(m, e.t), 0);
    endMs = Math.max(frames[frames.length - 1].t + 1000, lastEventT, micMs);
  }
  const dpr = session.dpr ?? 1;
  const pixels = { width: session.viewport.width * dpr, height: session.viewport.height * dpr };
  await assembleVideo(rawDir, frames, endMs, pixels, session.fps);
  const { durationMs } = await probe(join(rawDir, 'video.mp4'));
  const meta: ProjectMeta = {
    version: 1,
    name: session.name,
    viewport: { ...session.viewport, dpr },
    fps: session.fps,
    srcDurationMs: durationMs,
    glossary: session.glossary,
    stages: {},
  };
  if (opts.dom) meta.domRecording = opts.dom.eventCount > 0;
  await writeJson(join(root, 'project.json'), meta);

  // the video exists now, so the raw frames (about 66 MB per minute) are no longer needed
  if (!opts.keepRawFrames) {
    await rm(join(rawDir, 'frames'), { recursive: true, force: true });
    await rm(join(rawDir, 'frames.jsonl'), { force: true });
    await rm(join(rawDir, 'frames.concat.txt'), { force: true });
  }
  return { root, meta, warnings };
}

export class Recorder {
  private active: Active | null = null;
  private readonly cfg: RecorderConfig;
  private readonly now: () => number;

  constructor(private readonly deps: RecorderDeps) {
    this.cfg = { ...RECORDER_DEFAULTS, ...deps.config };
    this.now = deps.now ?? Date.now;
  }

  get status() {
    const a = this.active;
    return {
      running: a !== null,
      elapsedMs: a ? this.now() - a.startEpochMs : 0,
      counts: a ? { ...a.counts } : { clicks: 0, typing: 0, pages: 0 },
      /** The last few captured moments, newest first. */
      recent: a ? a.recent.map((m) => ({ ...m })) : [],
    };
  }

  async start(opts: { name: string; glossary?: GlossaryEntry[] }): Promise<{ root: string }> {
    if (this.active) throw new Error('already recording');
    const access = (await this.deps.micAccess?.()) ?? { ok: true as const };
    if (!access.ok) throw new Error(access.message);

    const startEpochMs = this.now();
    const { root } = await createProjectFolder(this.deps.baseDir, opts.name, new Date(startEpochMs));
    const rawDir = join(root, 'raw');
    const clock = new RecordingClock(this.cfg.clockSkewMs);
    clock.start(startEpochMs);
    const session: SessionFile = {
      name: opts.name,
      viewport: this.cfg.viewport,
      dpr: this.cfg.captureScale,
      fps: this.cfg.fps,
      glossary: opts.glossary ?? [],
      clockStartEpochMs: startEpochMs,
      micStartEpochMs: null,
    };
    const a: Active = {
      root,
      rawDir,
      clock,
      startEpochMs,
      eventLog: new EventLogWriter(join(rawDir, 'events.jsonl'), clock, this.cfg.flushIntervalMs),
      frameRecorder: new FrameRecorder(rawDir, clock),
      micChain: Promise.resolve(),
      session,
      counts: { clicks: 0, typing: 0, pages: 0 },
      recent: [],
      dom: null,
      domOn: false,
      warnings: [],
    };
    this.active = a;

    try {
      await writeFile(join(rawDir, 'session.json'), JSON.stringify(session, null, 2));
      const record = (raw: RawPageEvent) => {
        if (this.active !== a) return;
        if (a.clock.rawT(raw.epochMs) < 0) return;
        if (raw.type === 'click') a.counts.clicks++;
        else if (raw.type === 'type-start') a.counts.typing++;
        else if (raw.type === 'navigate') a.counts.pages++;
        a.eventLog.add(raw);
        const text = momentText(raw);
        if (text) a.recent = [{ t: a.clock.rawT(raw.epochMs), text }, ...a.recent].slice(0, 3);
      };
      this.deps.events.onEvent(record);
      this.deps.nav?.onNavigate((url, epochMs) => record({ epochMs, type: 'navigate', url }));
      this.deps.frames.onFrame((epochMs, jpeg) => {
        if (this.active === a) void a.frameRecorder.add(epochMs, jpeg);
      });
      const micPath = join(rawDir, 'mic.webm');
      this.deps.audio.onChunk((chunk) => {
        if (this.active === a) a.micChain = a.micChain.then(() => appendFile(micPath, chunk));
      });

      // before the frames: the page script must be in place before the first page loads
      if (this.deps.dom) {
        try {
          await this.deps.dom.start({ dir: join(rawDir, 'dom'), clock });
          a.domOn = true;
        } catch {
          // the recording matters more than the page recording: carry on with the screen only, and clean up what half-started
          await this.deps.dom.stop().catch(() => {});
          a.warnings.push(DOM_WARNING);
        }
      }
      const { startEpochMs: micStart } = await this.deps.audio.start();
      session.micStartEpochMs = micStart;
      await writeFile(join(rawDir, 'session.json'), JSON.stringify(session, null, 2));
      await this.deps.frames.start();
    } catch (e) {
      await this.abort();
      throw e;
    }
    return { root };
  }

  /** Closes every source and writer; never throws, returns the first problem so the caller can report it after cleanup. */
  private async closeSources(a: Active): Promise<Error | null> {
    const errors: Error[] = [];
    const step = async (fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (e) {
        errors.push(e as Error);
      }
    };
    await this.deps.frames.stop().catch(() => {});
    await this.deps.audio.stop().catch(() => {});
    if (this.deps.dom && a.domOn) {
      try {
        a.dom = await this.deps.dom.stop();
      } catch {
        a.dom = null;
        a.warnings.push(DOM_WARNING);
      }
    }
    await step(() => a.eventLog.close());
    await step(() => a.frameRecorder.close());
    await step(() => a.micChain);
    return errors[0] ?? null;
  }

  async stop(): Promise<Finished> {
    const a = this.active;
    if (!a) throw new Error('not recording');
    const endMs = Math.max(1, this.now() - a.startEpochMs);
    const problem = await this.closeSources(a);
    this.active = null; // whatever went wrong, the recorder is free again
    if (problem) throw problem;
    const finished = await finishProject(a.root, { endMs, session: a.session, keepRawFrames: this.cfg.keepRawFrames, dom: a.dom, warnings: a.warnings });
    if (a.dom && a.dom.eventCount > 0) {
      try {
        await attachNodesOnDisk(a.rawDir);
      } catch {
        finished.warnings.push('Clicks could not be matched to page elements; zoomed shots will use the screen recording.');
      }
    }
    return finished;
  }

  /** Stops everything and keeps the partial files; `recoverProject` can rebuild them later. */
  async abort(): Promise<void> {
    const a = this.active;
    if (!a) return;
    await this.closeSources(a);
    this.active = null;
  }
}

/** Rebuilds a project from the files an interrupted recording left behind. */
export async function recoverProject(root: string): Promise<Finished> {
  const rawDir = join(root, 'raw');
  const frames = await readFrames(rawDir);
  if (frames.length === 0) throw new Error(`nothing to recover in ${root}: no frames were saved`);
  let session: SessionFile;
  try {
    session = JSON.parse(await readFile(join(rawDir, 'session.json'), 'utf8')) as SessionFile;
  } catch {
    session = {
      name: 'recovered',
      viewport: RECORDER_DEFAULTS.viewport,
      dpr: 1,
      fps: RECORDER_DEFAULTS.fps,
      glossary: [],
      clockStartEpochMs: 0,
      micStartEpochMs: null,
    };
  }
  await recoverDomSessions(rawDir);
  return finishProject(root, { session, dom: await readDomSummary(rawDir) });
}
