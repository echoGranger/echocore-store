#!/usr/bin/env node
/**
 * Mirror supplier product art as small WebP files on our own domain.
 *
 * G2Bulk serves full-size PNG/JPG art (often 200 KB – 2 MB each) with a 1-hour
 * cache. Before each build this script downloads every active product's
 * supplier image once and writes two copies into public/img/m/:
 *   <name>-s.webp  480 px wide  → cards, tiles, lists
 *   <name>-l.webp  1280 px wide → home carousel and product hero
 * plus manifest.json (the mirrored names). vite.config.js reads the manifest
 * and the app swaps supplier URLs for these files (src/lib/imageUtils.js).
 *
 * Never fails the build: no Supabase env, a network error or a bad image just
 * means that product keeps its original URL. Files already in public/img/m are
 * reused (CI restores the folder from cache), so each image is converted once.
 *
 * Run: node scripts/mirror-images.mjs   (npm run build runs it first)
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { supplierArtKey } from '../src/lib/supplierArt.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(ROOT, 'public', 'img', 'm');
const MANIFEST = join(OUT_DIR, 'manifest.json');
const SIZES = { s: { width: 480, quality: 78 }, l: { width: 1280, quality: 74 } };
const MAX_BYTES = 12 * 1024 * 1024;
const CONCURRENCY = 6;

function loadDotEnv() {
  for (const file of ['.env.local', '.env']) {
    const path = join(ROOT, file);
    if (!existsSync(path)) continue;
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

function writeManifest(names) {
  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(MANIFEST, `${JSON.stringify([...names].sort())}\n`);
}

function previousManifest() {
  try {
    const list = JSON.parse(readFileSync(MANIFEST, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

const outPath = (name, size) => join(OUT_DIR, `${name}-${size}.webp`);
const hasBoth = (name) => Object.keys(SIZES).every((size) => existsSync(outPath(name, size)));

async function supplierImages(url, key) {
  const res = await fetch(`${url}/rest/v1/games?select=image_url,logo_url&active=eq.true`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`games query answered ${res.status}`);
  const sources = new Map(); // name → source URL (first one wins)
  for (const row of await res.json()) {
    for (const value of [row.image_url, row.logo_url]) {
      const name = supplierArtKey(value);
      if (name && !sources.has(name)) sources.set(name, value.trim());
    }
  }
  return sources;
}

async function mirrorOne(sharp, name, src) {
  const res = await fetch(src, { headers: { 'User-Agent': 'Mozilla/5.0 (image mirror)' }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (!String(res.headers.get('content-type') || '').startsWith('image/')) throw new Error('not an image');
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length > MAX_BYTES) throw new Error('too large');
  for (const [size, { width, quality }] of Object.entries(SIZES)) {
    await sharp(body).rotate().resize({ width, withoutEnlargement: true }).webp({ quality, effort: 5 }).toFile(outPath(name, size));
  }
  return body.length;
}

async function main() {
  loadDotEnv();
  const url = (process.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.VITE_SUPABASE_ANON_KEY || '';
  if (!url || !key) {
    console.log('[mirror-images] no Supabase env: keeping the current mirror');
    if (!existsSync(MANIFEST)) writeManifest([]);
    return;
  }

  let sources;
  try {
    sources = await supplierImages(url, key);
  } catch (err) {
    console.warn(`[mirror-images] could not list products (${err.message}): keeping the current mirror`);
    if (!existsSync(MANIFEST)) writeManifest([]);
    return;
  }

  mkdirSync(OUT_DIR, { recursive: true });
  const { default: sharp } = await import('sharp');
  const done = new Set();
  const todo = [];
  for (const [name, src] of sources) (hasBoth(name) ? done.add(name) : todo.push([name, src]));

  let fetched = 0;
  let failed = 0;
  const queue = [...todo];
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) {
      const [name, src] = queue.shift();
      try {
        fetched += await mirrorOne(sharp, name, src);
        done.add(name);
      } catch (err) {
        failed += 1;
        console.warn(`[mirror-images] ${name}: ${err.message}`);
      }
    }
  }));

  // Keep names that are still mirrored on disk from earlier runs (a product
  // that went inactive may come back); the files cost nothing to keep.
  for (const name of previousManifest()) if (hasBoth(name)) done.add(name);
  writeManifest(done);
  console.log(`[mirror-images] ${done.size} mirrored (${todo.length - failed} new, ${(fetched / 1048576).toFixed(1)} MB downloaded, ${failed} failed)`);
}

main().catch((err) => {
  console.warn(`[mirror-images] skipped: ${err.message}`);
});
