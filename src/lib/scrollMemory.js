/**
 * Remembers the scroll position of each history entry so Back/Forward return to where you were,
 * while normal link clicks still start at the top. Positions live in sessionStorage so they
 * survive a reload of the same tab.
 */
const STORAGE_KEY = 'echocore-scroll-positions';
const MAX_ENTRIES = 60;

function readAll() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAll(map) {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* storage full or blocked — scrolling still works, it just is not remembered */
  }
}

/** Keep only the newest entries (insertion order = age). */
export function trimPositions(map, max = MAX_ENTRIES) {
  const keys = Object.keys(map);
  if (keys.length <= max) return map;
  const kept = {};
  for (const key of keys.slice(keys.length - max)) kept[key] = map[key];
  return kept;
}

export function saveScrollPosition(key, y) {
  if (!key) return;
  const map = readAll();
  delete map[key];
  map[key] = Math.max(0, Math.round(Number(y) || 0));
  writeAll(trimPositions(map));
}

export function readScrollPosition(key) {
  if (!key) return null;
  const value = readAll()[key];
  return Number.isFinite(value) ? value : null;
}

/**
 * Decide where a navigation should land.
 * @param {'POP'|'PUSH'|'REPLACE'} navigationType
 * @param {number|null} saved — remembered y for the entry we arrived at
 * @returns {number|null} y to restore, 0 for top, or null to leave the page where it is
 */
export function pickScrollTarget(navigationType, saved, { samePath = false } = {}) {
  if (navigationType === 'POP') return saved != null ? saved : 0;
  // A REPLACE on the same path is a filter/query tweak (?status=…) — keep the reader in place
  if (navigationType === 'REPLACE' && samePath) return null;
  return 0;
}
