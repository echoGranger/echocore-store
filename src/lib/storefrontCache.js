/**
 * Stale-while-revalidate cache for the public storefront (catalog, home layout, settings).
 *
 * Repeat visits render from this cache immediately and refresh in the background, which
 * matters most on slow mobile links. Only PUBLIC data goes in here — callers must store
 * rows exactly as the anonymous API returns them (never admin wholesale/cost overlays).
 */

const PREFIX = 'echocore-sf:';
const VERSION = 1;
/** Entries older than this are ignored (the live fetch repopulates them). */
export const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Keep well under localStorage's ~5 MB quota. */
const MAX_ENTRY_CHARS = 1_500_000;

function getStorage() {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readStorefrontCache(key, { maxAgeMs = DEFAULT_MAX_AGE_MS, now = Date.now() } = {}) {
  const storage = getStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(PREFIX + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || entry.v !== VERSION || typeof entry.t !== 'number') return null;
    if (now - entry.t > maxAgeMs) return null;
    return entry.d ?? null;
  } catch {
    return null;
  }
}

export function writeStorefrontCache(key, data, { now = Date.now() } = {}) {
  const storage = getStorage();
  if (!storage || data == null) return false;
  try {
    const payload = JSON.stringify({ v: VERSION, t: now, d: data });
    if (payload.length > MAX_ENTRY_CHARS) return false;
    storage.setItem(PREFIX + key, payload);
    return true;
  } catch {
    // Quota exceeded / private mode: the cache is an optimisation, never required.
    return false;
  }
}

export function clearStorefrontCache(key) {
  if (!key || key === 'catalog') {
    memoCatalog = undefined;
    idbCatalog = null;
    idbRun('readwrite', (store) => store.delete('catalog'));
  }
  const storage = getStorage();
  if (!storage) return;
  try {
    if (key) storage.removeItem(PREFIX + key);
    else {
      Object.keys(storage)
        .filter((k) => k.startsWith(PREFIX))
        .forEach((k) => storage.removeItem(k));
    }
  } catch {
    // ignore
  }
}

/** Identifies which catalog a cache entry belongs to (mode, supplier filter, pull selection). */
export function catalogConfigKey(config = {}) {
  const mode = config?.g2bulkCatalogMode === 'live' ? 'live' : 'sync';
  const only = config?.g2bulkCatalogOnly === false ? 'all' : 'g2bulk';
  let pull;
  try {
    pull = JSON.stringify(config?.g2bulkPullSelection ?? null);
  } catch {
    pull = '';
  }
  return `${mode}|${only}|${pull}`;
}

/** True when two row lists are identical (used to skip pointless re-renders after a revalidate). */
export function sameRows(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

let memoCatalog;

/*
 * Big catalogs (thousands of offers, several MB) do not fit in localStorage, so they go to
 * IndexedDB instead. IndexedDB is async: main.jsx awaits preloadCachedCatalog() before the
 * first render, so readCachedCatalog() can stay synchronous for the initial state.
 */
const IDB_NAME = 'echocore-storefront';
const IDB_STORE = 'cache';
let idbCatalog = null;
let idbPromise;

function openIdb() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const request = indexedDB.open(IDB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Runs one request in its own transaction; resolves with its result, or null on any failure. */
async function idbRun(mode, makeRequest) {
  idbPromise ||= openIdb();
  const db = await idbPromise;
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, mode);
      const request = makeRequest(tx.objectStore(IDB_STORE));
      tx.oncomplete = () => resolve(request.result ?? null);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/** Loads a catalog kept in IndexedDB so the first render can use it. Never waits past timeoutMs. */
export async function preloadCachedCatalog({ timeoutMs = 400, now = Date.now() } = {}) {
  if (readStorefrontCache('catalog')) return;
  const entry = await Promise.race([
    idbRun('readonly', (store) => store.get('catalog')),
    new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
  if (!entry || entry.v !== VERSION || typeof entry.t !== 'number') return;
  if (now - entry.t > DEFAULT_MAX_AGE_MS) return;
  idbCatalog = entry.d ?? null;
  memoCatalog = undefined;
}

function writeIdbCatalog(data) {
  if (typeof indexedDB === 'undefined') return false;
  idbCatalog = data;
  const entry = { v: VERSION, t: Date.now(), d: data };
  // Cloning thousands of rows takes a moment: do it when the page is idle.
  const save = () => idbRun('readwrite', (store) => store.put(entry, 'catalog'));
  if (typeof requestIdleCallback === 'function') requestIdleCallback(save, { timeout: 4000 });
  else setTimeout(save, 0);
  return true;
}

/** Cached public catalog ({ games, offers, configKey }) or null. Memoised for the first render. */
export function readCachedCatalog() {
  if (memoCatalog !== undefined) return memoCatalog;
  const hit = readStorefrontCache('catalog') ?? idbCatalog;
  memoCatalog = hit && Array.isArray(hit.games) && Array.isArray(hit.offers) && hit.games.length > 0
    ? hit
    : null;
  return memoCatalog;
}

function stripNullFields(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (value !== null && value !== undefined) out[key] = value;
  }
  return out;
}

export function writeCachedCatalog({ games, offers, configKey }) {
  if (!Array.isArray(games) || !Array.isArray(offers) || games.length === 0) return false;
  memoCatalog = undefined;
  if (writeStorefrontCache('catalog', { games, offers, configKey })) return dropIdbCatalog();
  // Large catalogs (hundreds of games + thousands of offers) can exceed MAX_ENTRY_CHARS
  // due to repeated null columns; compact null fields so repeat visits still hydrate fast.
  const compact = {
    games: games.map(stripNullFields),
    offers: offers.map(stripNullFields),
    configKey,
  };
  if (writeStorefrontCache('catalog', compact)) return dropIdbCatalog();
  // Still too big for localStorage: keep it in IndexedDB, and drop any older, smaller copy
  // in localStorage so it cannot shadow the new one.
  clearLocalEntry('catalog');
  return writeIdbCatalog({ games, offers, configKey });
}

function dropIdbCatalog() {
  if (idbCatalog) {
    idbCatalog = null;
    idbRun('readwrite', (store) => store.delete('catalog'));
  }
  return true;
}

function clearLocalEntry(key) {
  try {
    getStorage()?.removeItem(PREFIX + key);
  } catch {
    // ignore
  }
}
