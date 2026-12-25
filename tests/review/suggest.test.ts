import { describe, expect, it } from 'vitest';
import { editDistance, suggestWords } from '../../src/review/suggest';
import type { RecEvent, Transcript } from '../../src/project/types';

const click = (text: string | null): RecEvent => ({ t: 1, type: 'click', x: 0, y: 0, box: null, selector: null, text });
const ctx = (over: Partial<{ events: RecEvent[]; glossary: { term: string; spoken?: string }[]; transcript: Transcript }> = {}) => ({
  events: [],
  glossary: [],
  transcript: { words: [] },
  ...over,
});
const texts = (r: { text: string }[]) => r.map((x) => x.text);

describe('editDistance', () => {
  it.each([
    ['safe', 'save', 1],
    ['costumer', 'customer', 2],
    ['kitten', 'sitting', 3],
    ['ab', 'ba', 1],
    ['', 'abc', 3],
    ['same', 'same', 0],
  ])('%s vs %s = %i', (a, b, d) => {
    expect(editDistance(a, b)).toBe(d);
  });
});

describe('suggestWords', () => {
  it('costumer suggests customer, from the text of a clicked button', () => {
    const r = suggestWords('costumer', ctx({ events: [click('Add customer')] }));
    expect(r[0]).toEqual({ text: 'customer', source: 'screen' });
  });

  it('safe suggests save, bottom suggests button', () => {
    expect(texts(suggestWords('safe', ctx({ events: [click('Save')] })))[0]).toBe('save');
    expect(texts(suggestWords('bottom', ctx({ events: [click('Add button')] })))[0]).toBe('button');
  });

  it('screen candidates rank above glossary above transcript, even when the others are closer', () => {
    const r = suggestWords(
      'plan',
      ctx({
        events: [click('Plans')],
        glossary: [{ term: 'planet' }],
        transcript: { words: [{ text: 'plain', start: 0, end: 10, confidence: 0.9 }] },
      }),
    );
    expect(r.map((x) => [x.text, x.source])).toEqual([
      ['plans', 'screen'],
      ['planet', 'glossary'],
      ['plain', 'transcript'],
    ]);
  });

  it('low-confidence transcript words are not used as candidates', () => {
    const r = suggestWords('plan', ctx({ transcript: { words: [{ text: 'plain', start: 0, end: 10, confidence: 0.3 }] } }));
    expect(r).toEqual([]);
  });

  it('follows the input casing', () => {
    expect(texts(suggestWords('Costumer', ctx({ events: [click('Add customer')] })))[0]).toBe('Customer');
    expect(texts(suggestWords('COSTUMER', ctx({ events: [click('Add customer')] })))[0]).toBe('CUSTOMER');
  });

  it('a casing-only difference suggests the glossary spelling (ACME -> Acme)', () => {
    const r = suggestWords('ACME', ctx({ glossary: [{ term: 'Acme Dashboard' }] }));
    expect(r).toEqual([{ text: 'Acme', source: 'glossary' }]);
  });

  it('never suggests the word itself', () => {
    expect(suggestWords('Save', ctx({ events: [click('Save')] }))).toEqual([]);
  });

  it('returns an empty list when nothing is close (Review Focus 4)', () => {
    expect(suggestWords('zzzzqqq', ctx({ events: [click('Add customer')], glossary: [{ term: 'Acme' }] }))).toEqual([]);
  });

  it.each(['कस्टमर', 'naïve', '2024', '', '!!!'])('does not throw on %j', (w) => {
    expect(() => suggestWords(w, ctx({ events: [click('Add customer')] }))).not.toThrow();
    expect(Array.isArray(suggestWords(w, ctx({ events: [click('Add customer')] })))).toBe(true);
  });

  it('returns at most max suggestions and collapses duplicates', () => {
    const events = [click('Plans'), click('plans'), click('plane'), click('plank'), click('planes')];
    const r = suggestWords('plan', ctx({ events }), 2);
    expect(r).toHaveLength(2);
    expect(new Set(texts(r)).size).toBe(2);
  });

  it('ignores clicks with no text', () => {
    expect(suggestWords('plan', ctx({ events: [click(null)] }))).toEqual([]);
  });

  it('never suggests the word itself in another casing from the transcript', () => {
    const transcript: Transcript = { words: [{ text: 'The', start: 0, end: 1, confidence: 0.95 }] };
    expect(suggestWords('the', ctx({ transcript }))).toEqual([]);
  });
});
