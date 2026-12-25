import { describe, expect, it } from 'vitest';
import { normalizeUrl } from '../../src/app/url';

describe('normalizeUrl', () => {
  it.each([
    ['example.com', 'https://example.com'],
    ['  example.com/path  ', 'https://example.com/path'],
    ['localhost:3000', 'http://localhost:3000'],
    ['localhost:3000/app?x=1', 'http://localhost:3000/app?x=1'],
    ['127.0.0.1:8080', 'http://127.0.0.1:8080'],
    ['192.168.1.5', 'http://192.168.1.5'],
    ['app.test:8443', 'https://app.test:8443'],
    ['https://a.test/x', 'https://a.test/x'],
    ['http://a.test', 'http://a.test'],
    ['file:///tmp/x.html', 'file:///tmp/x.html'],
    ['about:blank', 'about:blank'],
    ['', ''],
  ])('%s -> %s', (input, expected) => {
    expect(normalizeUrl(input)).toBe(expected);
  });
});
