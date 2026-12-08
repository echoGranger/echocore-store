#!/usr/bin/env node
/**
 * Snapshot the store's saved theme (store_settings.theme via get_site_theme)
 * into .cache/site-theme.json before each build. vite.config.js puts it into
 * index.html, so a first-time visitor's first paint already uses the store's
 * colours instead of the built-in defaults (no violet → gold flash). Returning
 * visitors use their cached saved theme; the app still fetches the live theme
 * and applies any change made since the build.
 *
 * Never fails the build: without Supabase env or on an error the previous
 * snapshot (or none) is kept.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.cache', 'site-theme.json');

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

async function main() {
  loadDotEnv();
  const url = (process.env.VITE_SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.VITE_SUPABASE_ANON_KEY || '';
  if (!url || !key) {
    console.log('[site-theme] no Supabase env: keeping the current snapshot');
    return;
  }
  const res = await fetch(`${url}/rest/v1/rpc/get_site_theme`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: '{}',
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`get_site_theme answered ${res.status}`);
  const theme = await res.json();
  if (!theme || typeof theme !== 'object' || Array.isArray(theme)) throw new Error('no theme object');
  // Plain string values only (the app sanitises again when it applies them).
  const clean = Object.fromEntries(
    Object.entries(theme).filter(([k, v]) => /^[a-z0-9-]+$/.test(k) && typeof v === 'string' && v.trim() && v.length < 2000),
  );
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify(clean)}\n`);
  console.log(`[site-theme] saved ${Object.keys(clean).length} theme values`);
}

main().catch((err) => console.warn(`[site-theme] skipped: ${err.message}`));
