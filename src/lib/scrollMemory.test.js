import { beforeEach, describe, expect, it } from 'vitest';
import { pickScrollTarget, readScrollPosition, saveScrollPosition, trimPositions } from './scrollMemory';

const memory = new Map();
globalThis.sessionStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
};

describe('scrollMemory', () => {
  beforeEach(() => memory.clear());

  it('goes back to the remembered spot on Back/Forward', () => {
    expect(pickScrollTarget('POP', 1840)).toBe(1840);
    expect(pickScrollTarget('POP', null)).toBe(0);
  });

  it('starts new pages at the top and leaves same-page filter tweaks alone', () => {
    expect(pickScrollTarget('PUSH', 900)).toBe(0);
    expect(pickScrollTarget('REPLACE', 900)).toBe(0);
    expect(pickScrollTarget('REPLACE', 900, { samePath: true })).toBeNull();
    expect(pickScrollTarget('PUSH', 900, { samePath: true })).toBeNull();
  });

  it('saves and reads positions per history entry', () => {
    saveScrollPosition('abc', 512.6);
    expect(readScrollPosition('abc')).toBe(513);
    expect(readScrollPosition('missing')).toBeNull();
  });

  it('keeps only the newest entries', () => {
    const map = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(trimPositions(map, 3))).toEqual(['k2', 'k3', 'k4']);
  });
});
