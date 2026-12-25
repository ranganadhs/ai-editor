import { describe, expect, it } from 'vitest';
import { ProjectMetaSchema, ScriptSchema, TranscriptSchema, ZoomStrengthSchema } from '../../src/project/types';

const baseMeta = {
  version: 1,
  viewport: { width: 1280, height: 720, dpr: 1 },
  fps: 30,
  srcDurationMs: 5000,
  glossary: [],
  stages: {},
};

describe('ProjectMetaSchema', () => {
  it('accepts a project.json without name or settings (older projects still load)', () => {
    expect(ProjectMetaSchema.parse(baseMeta)).toEqual(baseMeta);
  });
  it('accepts name and settings', () => {
    const m = { ...baseMeta, name: 'Add a customer', settings: { zoomStrength: 'punchy', voice: 'af_sarah' } };
    expect(ProjectMetaSchema.parse(m)).toEqual(m);
  });
  it('rejects an unknown zoom strength', () => {
    expect(() => ProjectMetaSchema.parse({ ...baseMeta, settings: { zoomStrength: 'extreme' } })).toThrow();
  });
});

describe('ZoomStrengthSchema', () => {
  it.each(['subtle', 'balanced', 'punchy'])('%s is valid', (v) => {
    expect(ZoomStrengthSchema.parse(v)).toBe(v);
  });
});

describe('TranscriptSchema', () => {
  it('accepts confidence and edited on words', () => {
    const t = { words: [{ text: 'hi', start: 0, end: 10, confidence: 0.4, edited: true }] };
    expect(TranscriptSchema.parse(t)).toEqual(t);
  });
});

describe('ScriptSchema', () => {
  it('accepts dropped entries', () => {
    const s = {
      status: 'draft',
      beats: [],
      dropped: [{ id: 1, raw: 'delete the old record', srcStart: 100, srcEnd: 900 }],
    };
    expect(ScriptSchema.parse(s)).toEqual(s);
  });
  it('still accepts a script without dropped', () => {
    expect(ScriptSchema.parse({ status: 'draft', beats: [] })).toEqual({ status: 'draft', beats: [] });
  });
});
