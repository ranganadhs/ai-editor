import { describe, expect, it } from 'vitest';
import { withBrewPath } from '../../src/app/path';

describe('withBrewPath', () => {
  it('adds the Homebrew folders in front of the minimal PATH a Finder-launched app gets', () => {
    expect(withBrewPath('/usr/bin:/bin:/usr/sbin:/sbin')).toBe('/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin');
  });
  it('does not repeat a folder that is already there', () => {
    expect(withBrewPath('/opt/homebrew/bin:/usr/bin')).toBe('/opt/homebrew/sbin:/usr/local/bin:/opt/homebrew/bin:/usr/bin');
  });
  it('copes with an empty PATH', () => {
    expect(withBrewPath('')).toBe('/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin');
    expect(withBrewPath(undefined)).toBe('/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin');
  });
});
