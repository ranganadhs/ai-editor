import { describe, expect, it } from 'vitest';
import { momentText } from '../../src/recorder/events/moment';

const base = { epochMs: 0 };
describe('momentText', () => {
  it('describes a click by the text of what was clicked', () => {
    expect(momentText({ ...base, type: 'click', x: 1, y: 2, box: null, selector: 'button', text: 'Add customer' })).toBe('Clicked "Add customer"');
    expect(momentText({ ...base, type: 'click', x: 1, y: 2, box: null, selector: null, text: null })).toBe('Clicked');
  });
  it('describes typing by the field it went into', () => {
    expect(momentText({ ...base, type: 'type-start', box: null, selector: 'input#name' })).toBe('Typed into input#name');
    expect(momentText({ ...base, type: 'type-start', box: null, selector: null })).toBe('Started typing');
  });
  it('describes a page change by its path, falling back to the whole text', () => {
    expect(momentText({ ...base, type: 'navigate', url: 'https://app.test/customers?x=1' })).toBe('Opened /customers');
    expect(momentText({ ...base, type: 'navigate', url: 'https://app.test' })).toBe('Opened /');
    expect(momentText({ ...base, type: 'navigate', url: 'not a url' })).toBe('Opened not a url');
  });
  it('ignores the internal blank page', () => {
    expect(momentText({ ...base, type: 'navigate', url: 'about:blank' })).toBeNull();
  });
  it('ignores moves, scrolls and the end of typing', () => {
    expect(momentText({ ...base, type: 'move', x: 1, y: 1 })).toBeNull();
    expect(momentText({ ...base, type: 'scroll', dy: 5 })).toBeNull();
    expect(momentText({ ...base, type: 'type-end' })).toBeNull();
  });
});
