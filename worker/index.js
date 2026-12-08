/**
 * ECHOCORE Store — Cloudflare Worker.
 *
 * Static files (dist/) are served by Workers Static Assets directly; this script
 * only runs for the paths listed in wrangler.jsonc `assets.run_worker_first`:
 *   /sitemap.xml      live sitemap with every active game
 *   /                 home: crawlable <noscript> links to every game
 *   /game/*           per-page title/description/OG/canonical + JSON-LD,
 *                     real 404 (noindex) for unknown games
 * Everything else, and any Supabase failure, falls back to the plain SPA.
 */
import {
  fullTitle,
  findOfferBySlug,
  gameLinksHtml,
  gamePageMeta,
  jsonLd,
  offerPageMeta,
  sitemapXml,
} from './seo.js';

const SUPABASE_CACHE_SECONDS = 300;
const HTML_CACHE = 'public, max-age=0, must-revalidate';

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'SAMEORIGIN',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
};

function siteOrigin(env, url) {
  const domain = String(env.SITE_DOMAIN || '').trim();
  return domain ? `https://${domain}` : url.origin;
}

function hasSupabase(env) {
  return Boolean(env.SUPABASE_URL && env.SUPABASE_ANON_KEY);
}

/**
 * Rows from Supabase REST. Throws when Supabase answers with an error, so a
 * Supabase outage is never mistaken for "this game does not exist" (which
 * would send crawlers a 404 + noindex for every game page).
 */
async function supabaseRows(env, table, query) {
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${query}`, {
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
      Accept: 'application/json',
    },
    // Cache good answers only: an error must not stick for the whole TTL.
    cf: { cacheTtlByStatus: { '200-299': SUPABASE_CACHE_SECONDS, '300-599': 0 }, cacheEverything: true },
  });
  if (!res.ok) throw new Error(`supabase ${table} answered ${res.status}`);
  const rows = await res.json();
  if (!Array.isArray(rows)) throw new Error(`supabase ${table} returned no rows array`);
  return rows;
}

const GAME_FIELDS = 'id,slug,name_ar,name_en,image_url,logo_url,created_at,g2bulk_synced_at';

function activeGames(env) {
  return supabaseRows(env, 'games', `select=${GAME_FIELDS}&active=eq.true&order=carousel_order.asc.nullslast,created_at.asc`);
}

/** The active game with this slug, or null when there is none. Throws if Supabase fails. */
async function gameBySlug(env, slug) {
  const rows = await supabaseRows(env, 'games', `select=${GAME_FIELDS}&active=eq.true&slug=eq.${encodeURIComponent(slug)}&limit=1`);
  return rows[0] || null;
}

function gameOffers(env, gameId) {
  return supabaseRows(env, 'public_offers', `select=id,name_ar,name_en,price,image_url&active=eq.true&game_id=eq.${encodeURIComponent(gameId)}`);
}

/**
 * The SPA's index.html. Asked for as "/" (html_handling redirects /index.html → /)
 * and without the browser's conditional headers, so we always get a full body
 * to rewrite instead of a 304.
 */
function spaShell(env, request) {
  const url = new URL(request.url);
  return env.ASSETS.fetch(new Request(new URL('/', url), { method: 'GET' }));
}

function withHeaders(response, extra = {}, status) {
  const res = new Response(response.body, {
    status: status ?? response.status,
    statusText: status ? undefined : response.statusText,
    headers: response.headers,
  });
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) res.headers.set(k, v);
  return res;
}

/** Rewrites the SPA shell's <head> for one page. */
function rewriteHead(shell, meta, origin, { noindex = false, bodyHtml = '' } = {}) {
  const title = fullTitle(meta.title);
  const canonical = `${origin}${meta.path}`;
  const setContent = (value) => ({ element(el) { el.setAttribute('content', value); } });

  let rewriter = new HTMLRewriter()
    .on('title', { element(el) { el.setInnerContent(title); } })
    .on('meta[name="description"]', setContent(meta.description))
    .on('meta[property="og:title"]', setContent(title))
    .on('meta[property="og:description"]', setContent(meta.description))
    .on('meta[property="og:url"]', setContent(canonical))
    .on('meta[property="og:image"]', setContent(meta.image))
    .on('meta[name="twitter:title"]', setContent(title))
    .on('meta[name="twitter:description"]', setContent(meta.description))
    .on('meta[name="twitter:image"]', setContent(meta.image))
    .on('link[rel="canonical"]', { element(el) { el.setAttribute('href', canonical); } })
    .on('head', {
      element(el) {
        if (noindex) el.append('<meta name="robots" content="noindex" />', { html: true });
        for (const block of meta.jsonLd || []) {
          el.append(`<script type="application/ld+json">${jsonLd(block)}</script>`, { html: true });
        }
      },
    });
  if (bodyHtml) {
    rewriter = rewriter.on('body', { element(el) { el.append(`<noscript>${bodyHtml}</noscript>`, { html: true }); } });
  }
  return rewriter.transform(shell);
}

async function handleSitemap(env, url) {
  const origin = siteOrigin(env, url);
  // No Supabase configured (local preview): static pages only. A Supabase
  // error throws and becomes a 503, so crawlers retry instead of dropping games.
  const games = hasSupabase(env) ? await activeGames(env) : [];
  return new Response(sitemapXml(games, origin), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

async function handleHome(env, request, url) {
  const shell = await spaShell(env, request);
  const games = hasSupabase(env) ? await activeGames(env) : [];
  if (!games.length) return withHeaders(shell, { 'Cache-Control': HTML_CACHE });
  const origin = siteOrigin(env, url);
  const html = new HTMLRewriter()
    .on('body', { element(el) { el.append(`<noscript>${gameLinksHtml(games, origin)}</noscript>`, { html: true }); } })
    .transform(shell);
  return withHeaders(html, { 'Cache-Control': HTML_CACHE });
}

async function handleGame(env, request, url, parts) {
  const [, slug, offerToken, extra] = parts; // ['game', slug, offer?, 'buy'?]
  const shell = await spaShell(env, request);
  const origin = siteOrigin(env, url);

  // The buy step is a private flow (robots.txt disallows it): plain shell.
  if (extra) return withHeaders(shell, { 'Cache-Control': HTML_CACHE, 'X-Robots-Tag': 'noindex' });

  if (!hasSupabase(env)) return withHeaders(shell, { 'Cache-Control': HTML_CACHE });

  // Only a successful "no such game" answer is a 404; Supabase errors throw
  // and fall back to the plain SPA in fetch() below.
  const game = await gameBySlug(env, decodeURIComponent(slug || ''));
  if (!game) {
    const notFound = { title: '', description: '', image: `${origin}/og-image.jpg`, path: url.pathname, jsonLd: [] };
    return withHeaders(rewriteHead(shell, notFound, origin, { noindex: true }), { 'Cache-Control': HTML_CACHE }, 404);
  }

  const offers = await gameOffers(env, game.id);
  if (offerToken) {
    const offer = findOfferBySlug(offers, offerToken);
    if (!offer) {
      return withHeaders(rewriteHead(shell, gamePageMeta(game, offers, origin), origin, { noindex: true }), { 'Cache-Control': HTML_CACHE }, 404);
    }
    return withHeaders(rewriteHead(shell, offerPageMeta(game, offer, origin), origin), { 'Cache-Control': HTML_CACHE });
  }
  return withHeaders(rewriteHead(shell, gamePageMeta(game, offers, origin), origin), { 'Cache-Control': HTML_CACHE });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const isGet = request.method === 'GET' || request.method === 'HEAD';
    try {
      if (isGet && url.pathname === '/sitemap.xml') return await handleSitemap(env, url);
      if (isGet && url.pathname === '/') return await handleHome(env, request, url);
      const parts = url.pathname.split('/').filter(Boolean);
      if (isGet && parts[0] === 'game' && parts[1]) return await handleGame(env, request, url, parts);
    } catch (err) {
      console.error('seo worker failed, serving plain SPA', err);
      if (url.pathname === '/sitemap.xml') {
        return new Response('Sitemap temporarily unavailable', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': '600', 'Cache-Control': 'no-store' },
        });
      }
      return withHeaders(await spaShell(env, request), { 'Cache-Control': HTML_CACHE });
    }
    return env.ASSETS.fetch(request);
  },
};
