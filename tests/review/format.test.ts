import { describe, expect, it } from 'vitest';
import { formatTranscriptReview } from '../../src/review/format';
import type { TranscriptReview } from '../../src/review/readModels';

const review: TranscriptReview = {
  glossary: [],
  threshold: 0.55,
  unsureCount: 2,
  lines: [
    {
      id: 0,
      startMs: 0,
      endMs: 11_000,
      words: [
        { index: 0, text: 'Add', confidence: 0.9, unsure: false },
        { index: 1, text: 'a', confidence: 0.9, unsure: false },
        { index: 2, text: 'costumer.', confidence: 0.38, unsure: true },
      ],
    },
    {
      id: 1,
      startMs: 65_000,
      endMs: 70_000,
      words: [{ index: 3, text: 'safe', confidence: 0.5, unsure: true }],
    },
  ],
  groups: [
    { key: 'costumer', text: 'costumer', count: 1, minConfidence: 0.38, indexes: [2], suggestions: [{ text: 'customer', source: 'screen' }] },
    { key: 'safe', text: 'safe', count: 1, minConfidence: 0.5, indexes: [3], suggestions: [] },
  ],
};

describe('formatTranscriptReview', () => {
  const out = formatTranscriptReview(review);

  it('prints each line with its time range and wraps unsure words in brackets with their confidence', () => {
    expect(out).toContain('0:00–0:11');
    expect(out).toContain('Add a [costumer. 38%]');
    expect(out).toContain('1:05–1:10');
    expect(out).toContain('[safe 50%]');
  });

  it('lists the words to check with suggestions and where they come from', () => {
    expect(out).toContain('costumer');
    expect(out).toMatch(/costumer.*38%.*customer \(screen\)/s);
    expect(out).toMatch(/safe.*50%.*no suggestion/s);
  });

  it('says so when nothing is in doubt', () => {
    expect(formatTranscriptReview({ ...review, groups: [], unsureCount: 0, lines: [] })).toMatch(/nothing to check/i);
  });
});
