import { describe, expect, it } from 'vitest';
import { withBrewPath } from '../../src/app/path';

describe('withBrewPath', () => {
  it('adds the Homebrew folders after the minimal PATH (so they never shadow a tool already on it) a Finder-launched app gets', () => {
    expect(withBrewPath('/usr/bin:/bin:/usr/sbin:/sbin')).toBe('/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin');
  });
  it('does not repeat a folder that is already there', () => {
    expect(withBrewPath('/opt/homebrew/bin:/usr/bin')).toBe('/opt/homebrew/bin:/usr/bin:/opt/homebrew/sbin:/usr/local/bin');
  });
  it('copes with an empty PATH', () => {
    expect(withBrewPath('')).toBe('/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin');
    expect(withBrewPath(undefined)).toBe('/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin');
  });
});
