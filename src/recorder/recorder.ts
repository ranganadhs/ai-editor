import { appendFile, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { probe } from '../lib/ffmpeg';
import { readEvents, writeJson } from '../project/store';
import type { GlossaryEntry, ProjectMeta } from '../project/types';
import { finalizeMic, type AudioSource, type MicAccessResult } from './audio';
import type { FrameSource, PageEventSource } from './browserSession';
import { RecordingClock } from './clock';
import { RECORDER_DEFAULTS, type RecorderConfig } from './config';
import { EventLogWriter, type RawPageEvent } from './eventLog';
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
  /** Checked before anything is created; the caller wires `ensureMicAccess` here. */
  micAccess?: () => Promise<MicAccessResult>;
  now?: () => number;
  config?: Partial<RecorderConfig>;
}

/** Written next to the raw files so an interrupted recording can be rebuilt. */
interface SessionFile {
  name: string;
  viewport: { width: number; height: number };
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

async function finishProject(
  root: string,
  opts: { endMs: number; session: SessionFile },
): Promise<{ root: string; meta: ProjectMeta }> {
  const rawDir = join(root, 'raw');
  const { session } = opts;
  await assembleVideo(rawDir, await readFrames(rawDir), opts.endMs, session.viewport, session.fps);
  const mic = await stat(join(rawDir, 'mic.webm')).catch(() => null);
  if (mic && mic.size > 0) {
    const offset = session.micStartEpochMs !== null ? session.micStartEpochMs - session.clockStartEpochMs : 0;
    await finalizeMic(rawDir, offset);
  }
  const { durationMs } = await probe(join(rawDir, 'video.mp4'));
  const meta: ProjectMeta = {
    version: 1,
    viewport: { ...session.viewport, dpr: 1 },
    fps: session.fps,
    srcDurationMs: durationMs,
    glossary: session.glossary,
    stages: {},
  };
  await writeJson(join(root, 'project.json'), meta);
  return { root, meta };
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
    };
    this.active = a;
    await writeFile(join(rawDir, 'session.json'), JSON.stringify(session, null, 2));

    const record = (raw: RawPageEvent) => {
      if (this.active !== a) return;
      if (a.clock.rawT(raw.epochMs) < 0) return;
      if (raw.type === 'click') a.counts.clicks++;
      else if (raw.type === 'type-start') a.counts.typing++;
      else if (raw.type === 'navigate') a.counts.pages++;
      a.eventLog.add(raw);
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

    try {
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

  private async closeSources(a: Active): Promise<void> {
    await this.deps.frames.stop().catch(() => {});
    await this.deps.audio.stop().catch(() => {});
    await a.eventLog.close();
    await a.frameRecorder.close();
    await a.micChain;
  }

  async stop(): Promise<{ root: string; meta: ProjectMeta }> {
    const a = this.active;
    if (!a) throw new Error('not recording');
    const endMs = Math.max(1, this.now() - a.startEpochMs);
    await this.closeSources(a);
    this.active = null;
    return finishProject(a.root, { endMs, session: a.session });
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
export async function recoverProject(root: string): Promise<{ root: string; meta: ProjectMeta }> {
  const rawDir = join(root, 'raw');
  const frames = await readFrames(rawDir);
  if (frames.length === 0) throw new Error(`nothing to recover in ${root}: no frames were saved`);
  const events = await readEvents(join(rawDir, 'events.jsonl')).catch(() => []);
  const lastEventT = events.length ? events[events.length - 1].t : 0;
  const endMs = Math.max(frames[frames.length - 1].t + 1000, lastEventT);
  let session: SessionFile;
  try {
    session = JSON.parse(await readFile(join(rawDir, 'session.json'), 'utf8')) as SessionFile;
  } catch {
    session = {
      name: 'recovered',
      viewport: RECORDER_DEFAULTS.viewport,
      fps: RECORDER_DEFAULTS.fps,
      glossary: [],
      clockStartEpochMs: 0,
      micStartEpochMs: null,
    };
  }
  return finishProject(root, { endMs, session });
}
