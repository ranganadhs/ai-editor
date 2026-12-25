import { describe, expect, it } from 'vitest';
import { buildTimeMap, outToSrc, remapEvents, srcToOut } from '../../src/core/timemap';
import type { Beat, RecEvent, Segment } from '../../src/project/types';

const b = (id: number, srcStart: number, srcEnd: number): Beat => ({ id, text: `beat ${id}`, srcStart, srcEnd });
const len = (s: Segment) => s.outEnd - s.outStart;
const beatSeg = (segs: Segment[]) => segs.find((s) => s.kind === 'beat')!;
const click = (t: number): RecEvent => ({ t, type: 'click', x: 1, y: 1, box: null, selector: null, text: null });

describe('buildTimeMap beats', () => {
  it('beat at natural pace', () => {
    const map = buildTimeMap({ beats: [b(1, 1000, 5000)], narrationMs: { 1: 4000 }, events: [], srcDurationMs: 5000 });
    const s = beatSeg(map.segments);
    expect(s.speed).toBe(1);
    expect(len(s)).toBe(4000);
    expect(s.hold).toBe(0);
  });

  it('shorter narration within clamp speeds up', () => {
    const map = buildTimeMap({ beats: [b(1, 1000, 5000)], narrationMs: { 1: 3000 }, events: [], srcDurationMs: 5000 });
    const s = beatSeg(map.segments);
    expect(s.speed).toBeCloseTo(1.3333, 3);
    expect(len(s)).toBeCloseTo(3000, 6);
  });

  it('much shorter narration clamps at 1.6x', () => {
    const map = buildTimeMap({ beats: [b(1, 1000, 5000)], narrationMs: { 1: 1000 }, events: [], srcDurationMs: 5000 });
    const s = beatSeg(map.segments);
    expect(s.speed).toBe(1.6);
    expect(len(s)).toBeCloseTo(2500, 6);
  });

  it('much longer narration holds the last frame', () => {
    const map = buildTimeMap({ beats: [b(1, 1000, 1400)], narrationMs: { 1: 6000 }, events: [], srcDurationMs: 1400 });
    const s = beatSeg(map.segments);
    expect(s.speed).toBe(0.6);
    expect(s.hold).toBeCloseTo(5333.33, 1);
    expect(len(s)).toBeCloseTo(6000, 6);
    expect(srcToOut(map, 1400)).toBeCloseTo(s.outStart + 666.67, 1);
    expect(outToSrc(map, s.outStart + 6000)).toBe(1400);
    for (const seg of map.segments) {
      for (const v of [seg.outStart, seg.outEnd, seg.speed, seg.hold]) expect(Number.isFinite(v)).toBe(true);
      expect(len(seg)).toBeGreaterThan(0);
    }
  });
});

describe('buildTimeMap gaps', () => {
  const gapOut = (map: ReturnType<typeof buildTimeMap>) =>
    map.segments.filter((s) => s.kind === 'gap').reduce((n, s) => n + len(s), 0);

  it('gap of 1000 ms stays real speed', () => {
    const map = buildTimeMap({ beats: [b(1, 1000, 2000)], narrationMs: { 1: 1000 }, events: [], srcDurationMs: 2000 });
    expect(gapOut(map)).toBe(1000);
  });

  it('idle gap of 3000 ms with no events becomes 500 ms', () => {
    const map = buildTimeMap({ beats: [b(1, 3000, 4000)], narrationMs: { 1: 1000 }, events: [click(3500)], srcDurationMs: 4000 });
    expect(gapOut(map)).toBeCloseTo(500, 6);
  });

  it('gap of 5000 ms with an event becomes 2000 + 1000 = 3000 ms', () => {
    const map = buildTimeMap({ beats: [b(1, 5000, 6000)], narrationMs: { 1: 1000 }, events: [click(2500)], srcDurationMs: 6000 });
    expect(gapOut(map)).toBeCloseTo(3000, 6);
  });

  it('mouse moves alone do not count as activity: an idle gap with only moves is trimmed', () => {
    const moves: RecEvent[] = Array.from({ length: 30 }, (_, i) => ({ t: 100 + i * 100, type: 'move', x: i, y: i }));
    const map = buildTimeMap({ beats: [b(1, 3000, 4000)], narrationMs: { 1: 1000 }, events: [...moves, click(3500)], srcDurationMs: 4000 });
    expect(gapOut(map)).toBeCloseTo(500, 6);
  });

  it('silent typing across a gap is activity: sped up, never cut', () => {
    const typing: RecEvent[] = [
      { t: 1900, type: 'type-start', box: null, selector: null },
      { t: 9900, type: 'type-end' },
    ];
    const map = buildTimeMap({
      beats: [b(1, 1000, 2000), b(2, 10_000, 11_000)],
      narrationMs: { 1: 1000, 2: 1000 },
      events: typing,
      srcDurationMs: 11_000,
    });
    // gap 2000..10000 = 8000 ms: 2000 at real speed + 6000 at 3x = 4000
    const middle = map.segments.filter((s) => s.kind === 'gap' && s.srcStart >= 2000 && s.srcEnd <= 10_000);
    expect(middle.reduce((n, s) => n + len(s), 0)).toBeCloseTo(4000, 6);
  });

  it('a recording with no activity at all is sped up, never cut to 500 ms', () => {
    const map = buildTimeMap({ beats: [], narrationMs: {}, events: [], srcDurationMs: 24_000 });
    expect(map.totalOutMs).toBeCloseTo(2000 + 22_000 / 3, 6);
  });

  it('zero beats and no events still gives totalOutMs > 0', () => {
    const map = buildTimeMap({ beats: [], narrationMs: {}, events: [], srcDurationMs: 10_000 });
    expect(map.totalOutMs).toBeGreaterThan(0);
  });
});

describe('mapping functions', () => {
  const map = buildTimeMap({
    beats: [b(1, 2000, 6000), b(2, 9000, 11_000)],
    narrationMs: { 1: 2500, 2: 3000 },
    events: [click(3000), click(10_000)],
    srcDurationMs: 12_000,
  });

  it('segments are contiguous in source and srcToOut is non-decreasing', () => {
    expect(map.segments[0].srcStart).toBe(0);
    expect(map.segments.at(-1)!.srcEnd).toBe(12_000);
    map.segments.slice(1).forEach((s, i) => {
      expect(s.srcStart).toBe(map.segments[i].srcEnd);
      expect(s.outStart).toBeCloseTo(map.segments[i].outEnd, 6);
    });
    let prev = -1;
    for (let i = 0; i <= 50; i++) {
      const out = srcToOut(map, (12_000 * i) / 50);
      expect(out).toBeGreaterThanOrEqual(prev);
      prev = out;
    }
  });

  it('remapEvents maps a click inside a sped-up beat and keeps order', () => {
    const beat = map.segments.find((s) => s.kind === 'beat' && s.beatId === 1)!;
    const [first, second] = remapEvents([click(3000), click(10_000)], map);
    expect(first.t).toBeCloseTo(beat.outStart + (3000 - 2000) / beat.speed, 6);
    expect(second.t).toBeGreaterThan(first.t);
    expect(first.type).toBe('click');
  });
});

describe('buildTimeMap keeps every beat', () => {
  it('overlapping, zero-length and past-the-end beats all get a beat segment with their narration', () => {
    const beats = [b(1, 1000, 3000), b(2, 2000, 2500), b(3, 5000, 5000), b(4, 12_500, 14_000)];
    const map = buildTimeMap({
      beats,
      narrationMs: { 1: 1000, 2: 1000, 3: 1000, 4: 1000 },
      events: [click(1500)],
      srcDurationMs: 12_000,
    });
    for (const id of [1, 2, 3, 4]) {
      const seg = map.segments.find((s) => s.kind === 'beat' && s.beatId === id);
      expect(seg, `beat ${id} present`).toBeDefined();
      expect(len(seg!)).toBeGreaterThanOrEqual(1000 - 1e-6);
    }
    for (const s of map.segments) {
      expect(Number.isFinite(s.outStart + s.outEnd + s.speed + s.hold)).toBe(true);
      expect(s.srcEnd).toBeGreaterThanOrEqual(s.srcStart);
    }
    expect(map.segments.at(-1)!.srcEnd).toBe(12_000);
  });
});
