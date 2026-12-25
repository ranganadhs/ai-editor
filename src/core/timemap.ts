import type { Beat, RecEvent, Segment, TimeMap } from '../project/types';

export interface TimeMapOptions {
  minSpeed: number;
  maxSpeed: number;
  idleTrimThresholdMs: number;
  idleKeepMs: number;
  gapRealtimeMs: number;
  gapSpeed: number;
}

export const DEFAULT_TIMEMAP: TimeMapOptions = {
  minSpeed: 0.6,
  maxSpeed: 1.6,
  idleTrimThresholdMs: 1500,
  idleKeepMs: 500,
  gapRealtimeMs: 2000,
  gapSpeed: 3,
};

type SegmentDraft = Omit<Segment, 'outStart' | 'outEnd'>;

export function buildTimeMap(
  input: { beats: Beat[]; narrationMs: Record<number, number>; events: RecEvent[]; srcDurationMs: number },
  opts: Partial<TimeMapOptions> = {},
): TimeMap {
  const o = { ...DEFAULT_TIMEMAP, ...opts };
  const drafts: SegmentDraft[] = [];

  // Activity = anything but mouse movement, plus the whole span of an open typing session.
  const activity = input.events.filter((e) => e.type !== 'move');
  const hasAnyActivity = activity.length > 0;
  const typingSpans: { from: number; to: number }[] = [];
  for (const e of input.events) {
    if (e.type !== 'type-start') continue;
    const end = input.events.find((x) => x.type === 'type-end' && x.t >= e.t);
    typingSpans.push({ from: e.t, to: end ? end.t : input.srcDurationMs });
  }
  const gapIsActive = (start: number, end: number) =>
    activity.some((e) => e.t >= start && e.t < end) || typingSpans.some((s) => s.from < end && s.to > start);

  const addGap = (start: number, end: number) => {
    const g = end - start;
    if (g <= 0) return;
    const gap = (srcStart: number, srcEnd: number, speed: number): SegmentDraft => ({
      kind: 'gap',
      srcStart,
      srcEnd,
      speed,
      hold: 0,
    });
    if (g <= o.idleTrimThresholdMs) {
      drafts.push(gap(start, end, 1));
    } else if (hasAnyActivity && !gapIsActive(start, end)) {
      drafts.push(gap(start, end, g / o.idleKeepMs));
    } else if (g <= o.gapRealtimeMs) {
      drafts.push(gap(start, end, 1));
    } else {
      drafts.push(gap(start, start + o.gapRealtimeMs, 1));
      drafts.push(gap(start + o.gapRealtimeMs, end, o.gapSpeed));
    }
  };

  let cursor = 0;
  const beats = [...input.beats].sort((a, b) => a.srcStart - b.srcStart);
  for (const beat of beats) {
    // Never drop a beat: clamp it into the unused part of the recording. If nothing is left of its
    // source span, it becomes a zero-length segment and its narration plays over a held frame.
    const start = Math.min(Math.max(beat.srcStart, cursor), input.srcDurationMs);
    const end = Math.min(Math.max(beat.srcEnd, start), input.srcDurationMs);
    addGap(cursor, start);
    const srcLen = end - start;
    const narration = input.narrationMs[beat.id];
    const narr = narration && narration > 0 ? narration : srcLen;
    const s = srcLen / narr;
    let speed = s;
    let hold = 0;
    if (s > o.maxSpeed) speed = o.maxSpeed;
    else if (s < o.minSpeed) {
      speed = o.minSpeed;
      hold = narr - srcLen / o.minSpeed;
    }
    drafts.push({ kind: 'beat', beatId: beat.id, srcStart: start, srcEnd: end, speed, hold });
    cursor = end;
  }
  addGap(cursor, input.srcDurationMs);

  let out = 0;
  const segments: Segment[] = drafts.map((d) => {
    const outStart = out;
    out += (d.srcEnd - d.srcStart) / d.speed + d.hold;
    return { ...d, outStart, outEnd: out };
  });
  return { segments, totalOutMs: out };
}

/** Half-open on the source side except for the last segment, which is closed. */
function findBySrc(map: TimeMap, srcMs: number): Segment | undefined {
  const segs = map.segments;
  if (segs.length === 0) return undefined;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (srcMs < segs[mid].srcEnd) hi = mid;
    else lo = mid + 1;
  }
  return segs[lo];
}

export function srcToOut(map: TimeMap, srcMs: number): number {
  const seg = findBySrc(map, srcMs);
  if (!seg) return 0;
  const clamped = Math.min(Math.max(srcMs, seg.srcStart), seg.srcEnd);
  return seg.outStart + (clamped - seg.srcStart) / seg.speed;
}

export function outToSrc(map: TimeMap, outMs: number): number {
  const segs = map.segments;
  if (segs.length === 0) return 0;
  let lo = 0;
  let hi = segs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (outMs < segs[mid].outEnd) hi = mid;
    else lo = mid + 1;
  }
  const seg = segs[lo];
  const dt = Math.max(0, outMs - seg.outStart);
  const videoLen = (seg.srcEnd - seg.srcStart) / seg.speed;
  if (dt >= videoLen) return seg.srcEnd;
  return seg.srcStart + dt * seg.speed;
}

export function remapEvents(events: RecEvent[], map: TimeMap): RecEvent[] {
  return events.map((e) => ({ ...e, t: srcToOut(map, e.t) }));
}
