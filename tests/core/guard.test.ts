import { describe, expect, it } from 'vitest';
import { basicClean, findUnsupportedTerms, negationCount } from '../../src/core/guard';

describe('findUnsupportedTerms', () => {
  it('flags Payroll when the support text lacks it', () => {
    expect(findUnsupportedTerms('Open the Payroll tab', ['open the tab'])).toEqual(['Payroll']);
  });
  it('allows Billing when support contains "billing"', () => {
    expect(findUnsupportedTerms('Open the Billing tab', ['click on billing'])).toEqual([]);
  });
  it('ignores sentence-initial capitals', () => {
    expect(findUnsupportedTerms('Now we open settings. Then we save.', ['we open settings then we save'])).toEqual([]);
  });
  it('does not flag contractions or the pronoun I', () => {
    expect(findUnsupportedTerms("Today, I'll show you what we've built, and I think it's fine.", ['today i will show you what we have built and i think it is fine'])).toEqual([]);
  });
  it('flags numbers that were not in the source', () => {
    expect(findUnsupportedTerms('Add 25 students', ['add students'])).toEqual(['25']);
  });
});

describe('basicClean', () => {
  it('removes fillers and repeated words, capitalizes and ends with a period', () => {
    expect(basicClean('um so uh we we click save')).toBe('So we click save.');
  });
  it('returns an empty string when only fillers remain', () => {
    expect(basicClean('um uh')).toBe('');
  });
  it('keeps existing terminal punctuation', () => {
    expect(basicClean('is that right?')).toBe('Is that right?');
  });
});

describe('negationCount', () => {
  it('counts negation words and n\'t contractions', () => {
    expect(negationCount("You cannot undo this, and don't do it without asking, not ever")).toBe(4);
  });
  it('is zero for plain text', () => {
    expect(negationCount('You can undo this at any time.')).toBe(0);
  });
});
