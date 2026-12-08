import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from './index.js';

const SHELL = '<!doctype html><html><head><title>ECHOCORE Store</title></head><body><div id="root"></div></body></html>';

/** Cloudflare's HTMLRewriter does not exist in Node: pass the HTML through unchanged. */
class PassThroughRewriter {
  on() { return this; }
  transform(response) { return response; }
}

function makeEnv(overrides = {}) {
  return {
    SUPABASE_URL: 'https://example.supabase.co',
    SUPABASE_ANON_KEY: 'anon',
    SITE_DOMAIN: 'echocore412.com',
    ASSETS: { fetch: vi.fn(async () => new Response(SHELL, { headers: { 'Content-Type': 'text/html' } })) },
    ...overrides,
  };
}

function supabaseAnswers(byTable) {
  globalThis.fetch = vi.fn(async (input) => {
    const table = new URL(String(input)).pathname.split('/').pop();
    const [status, body] = byTable[table] ?? [500, { message: 'boom' }];
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
}

const get = (path) => new Request(`https://echocore412.com${path}`);

describe('worker fetch', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.HTMLRewriter = PassThroughRewriter;
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
    delete globalThis.HTMLRewriter;
    vi.restoreAllMocks();
  });

  it('serves the plain page (not a 404) for a game when Supabase fails', async () => {
    supabaseAnswers({ games: [503, { message: 'unavailable' }] });
    const res = await worker.fetch(get('/game/pubgm'), makeEnv());
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Robots-Tag')).toBeNull();
    expect(await res.text()).toContain('<div id="root">');
  });

  it('serves the plain page for a pack when the offers query fails', async () => {
    supabaseAnswers({
      games: [200, [{ id: 'g1', slug: 'pubgm', name_en: 'PUBG Mobile' }]],
      public_offers: [500, { message: 'boom' }],
    });
    const res = await worker.fetch(get('/game/pubgm/60-uc'), makeEnv());
    expect(res.status).toBe(200);
  });

  it('answers 404 only when Supabase says the game does not exist', async () => {
    supabaseAnswers({ games: [200, []] });
    const res = await worker.fetch(get('/game/no-such-game'), makeEnv());
    expect(res.status).toBe(404);
  });

  it('answers 503 for the sitemap when Supabase fails, so crawlers retry', async () => {
    supabaseAnswers({ games: [500, { message: 'boom' }] });
    const res = await worker.fetch(get('/sitemap.xml'), makeEnv());
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBeTruthy();
  });

  it('lists games in the sitemap when Supabase answers', async () => {
    supabaseAnswers({ games: [200, [{ id: 'g1', slug: 'pubgm', name_en: 'PUBG Mobile' }]] });
    const res = await worker.fetch(get('/sitemap.xml'), makeEnv());
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('https://echocore412.com/game/pubgm');
  });

  it('serves the plain page without Supabase settings (local preview)', async () => {
    globalThis.fetch = vi.fn();
    const res = await worker.fetch(get('/game/pubgm'), makeEnv({ SUPABASE_URL: '' }));
    expect(res.status).toBe(200);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });
});
