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

async function supabaseRows(env, table, query) {
  if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return null;
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/${table}?${query}`, {
    headers: {
      apikey: env.SUPABASE_ANON_KEY,
      Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
      Accept: 'application/json',
    },
    cf: { cacheTtl: SUPABASE_CACHE_SECONDS, cacheEverything: true },
  });
  if (!res.ok) return null;
  return res.json();
}

const GAME_FIELDS = 'id,slug,name_ar,name_en,image_url,logo_url,created_at,g2bulk_synced_at';

function activeGames(env) {
  return supabaseRows(env, 'games', `select=${GAME_FIELDS}&active=eq.true&order=carousel_order.asc.nullslast,created_at.asc`);
}

function gameBySlug(env, slug) {
  return supabaseRows(env, 'games', `select=${GAME_FIELDS}&active=eq.true&slug=eq.${encodeURIComponent(slug)}&limit=1`)
    .then((rows) => (Array.isArray(rows) ? rows[0] || null : null));
}

function gameOffers(env, gameId) {
  return supabaseRows(env, 'public_offers', `select=id,name_ar,name_en,price,image_url&active=eq.true&game_id=eq.${encodeURIComponent(gameId)}`)
    .then((rows) => (Array.isArray(rows) ? rows : []));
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
  const games = (await activeGames(env)) || [];
  return new Response(sitemapXml(games, origin), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
    },
  });
}

async function handleHome(env, request, url) {
  const shell = await spaShell(env, request);
  const games = await activeGames(env);
  if (!games?.length) return withHeaders(shell, { 'Cache-Control': HTML_CACHE });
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

  const game = await gameBySlug(env, decodeURIComponent(slug || ''));
  if (game === null && env.SUPABASE_URL) {
    const notFound = { title: '', description: '', image: `${origin}/og-image.jpg`, path: url.pathname, jsonLd: [] };
    return withHeaders(rewriteHead(shell, notFound, origin, { noindex: true }), { 'Cache-Control': HTML_CACHE }, 404);
  }
  if (!game) return withHeaders(shell, { 'Cache-Control': HTML_CACHE });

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
      return spaShell(env, request);
    }
    return env.ASSETS.fetch(request);
  },
};
