import { describe, expect, it } from 'vitest';
import {
  buildCanonicalUrl,
  shouldRedirectToCanonicalHost,
} from './siteDomain';

describe('shouldRedirectToCanonicalHost', () => {
  it('does not redirect when already on apex', () => {
    expect(shouldRedirectToCanonicalHost('echocore412.com', 'echocore412.com')).toBe(false);
  });

  it('redirects www to apex', () => {
    expect(shouldRedirectToCanonicalHost('www.echocore412.com', 'echocore412.com')).toBe(true);
  });

  it('skips localhost', () => {
    expect(shouldRedirectToCanonicalHost('localhost', 'echocore412.com')).toBe(false);
  });

  it('skips unrelated hosts (e.g. github.io preview)', () => {
    expect(shouldRedirectToCanonicalHost('gh-zx.github.io', 'echocore412.com')).toBe(false);
  });
});

describe('buildCanonicalUrl', () => {
  it('keeps path and query on https apex', () => {
    expect(buildCanonicalUrl({
      configuredHost: 'echocore412.com',
      pathname: '/games',
      search: '?q=1',
      hash: '#x',
    })).toBe('https://echocore412.com/games?q=1#x');
  });
});
