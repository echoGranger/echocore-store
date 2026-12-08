/**
 * Server-side SEO for the Cloudflare Worker: per-page <title>/description/
 * Open Graph/canonical, JSON-LD, and the live sitemap.
 *
 * Crawlers and link previews (Google, WhatsApp, Telegram, X…) read these from
 * the first HTML response, before any React runs. Pure functions only, so they
 * are unit-tested (worker/seo.test.js).
 */
import { translations } from '../src/data/translations.js';
import { brandUserText } from '../src/lib/branding.js';
import { formatMessage } from '../src/lib/i18n.js';
import { getOfferSlug } from '../src/lib/offerRoutes.js';

export const SITE_NAME = 'ECHOCORE Store';

const t = translations.ar;

/** Public pages listed in the sitemap (account/checkout pages stay out, see robots.txt). */
export const STATIC_ROUTES = [
  { path: '/', changefreq: 'daily', priority: '1.0' },
  { path: '/games', changefreq: 'daily', priority: '0.9' },
  { path: '/gift-cards', changefreq: 'daily', priority: '0.9' },
  { path: '/sale', changefreq: 'daily', priority: '0.8' },
  { path: '/events', changefreq: 'weekly', priority: '0.7' },
  { path: '/suggested', changefreq: 'weekly', priority: '0.7' },
  { path: '/faq', changefreq: 'monthly', priority: '0.6' },
  { path: '/how', changefreq: 'monthly', priority: '0.6' },
  { path: '/contact', changefreq: 'monthly', priority: '0.5' },
  { path: '/privacy', changefreq: 'yearly', priority: '0.3' },
  { path: '/terms', changefreq: 'yearly', priority: '0.3' },
];

export function escapeXml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** JSON for a <script type="application/ld+json"> block (no "</script>" breakout). */
export function jsonLd(data) {
  return JSON.stringify(data).replace(/</g, '\\u003c');
}

function gameName(game) {
  return brandUserText(game?.name_ar || game?.name_en || '');
}

function offerName(offer) {
  return brandUserText(offer?.name_ar || offer?.name_en || '');
}

function money(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : null;
}

function priceRange(offers = []) {
  const prices = offers.map((o) => Number(o.price)).filter((n) => Number.isFinite(n) && n > 0);
  if (!prices.length) return null;
  return { low: Math.min(...prices), high: Math.max(...prices), count: prices.length };
}

function bareHost(hostname = '') {
  return String(hostname).toLowerCase().replace(/^www\./, '');
}

/**
 * Absolute image URL for meta tags. Our own art may be stored with an older
 * host (www.echocore412.com): point it at the canonical origin so link
 * previews don't depend on following a redirect. Anything else is used as-is.
 */
export function absoluteImage(url, origin) {
  if (!url) return `${origin}/og-image.jpg`;
  if (url.startsWith('/')) return `${origin}${url}`;
  if (/^https?:\/\/api\.g2bulk\.com\//i.test(url)) return `${origin}/og-image.jpg`;
  try {
    const parsed = new URL(url);
    if (bareHost(parsed.hostname) === bareHost(new URL(origin).hostname)) {
      return `${origin}${parsed.pathname}${parsed.search}`;
    }
  } catch {
    /* not a URL: use as-is */
  }
  return url;
}

export function sitemapXml(games = [], origin) {
  const today = new Date().toISOString().slice(0, 10);
  const rows = STATIC_ROUTES.map((r) => ({ loc: `${origin}${r.path}`, ...r }));
  for (const game of games) {
    if (!game?.slug) continue;
    rows.push({
      loc: `${origin}/game/${encodeURIComponent(game.slug)}`,
      changefreq: 'daily',
      priority: '0.8',
      lastmod: (game.g2bulk_synced_at || game.created_at || '').slice(0, 10) || today,
    });
  }
  const body = rows.map((r) => [
    '  <url>',
    `    <loc>${escapeXml(r.loc)}</loc>`,
    r.lastmod ? `    <lastmod>${r.lastmod}</lastmod>` : null,
    `    <changefreq>${r.changefreq}</changefreq>`,
    `    <priority>${r.priority}</priority>`,
    '  </url>',
  ].filter(Boolean).join('\n')).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

function breadcrumb(origin, items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: `${origin}${item.path}`,
    })),
  };
}

/** Meta + JSON-LD for /game/:slug */
export function gamePageMeta(game, offers = [], origin) {
  const name = gameName(game);
  const range = priceRange(offers);
  const path = `/game/${encodeURIComponent(game.slug)}`;
  const description = range
    ? formatMessage(t.seoGamePageDescription, { game: name, count: range.count, price: money(range.low) })
    : formatMessage(t.seoGamePageDescriptionNoPrice, { game: name });
  const image = absoluteImage(game.image_url || game.logo_url, origin);

  const product = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: formatMessage(t.seoGameProductName, { game: name }),
    description,
    image,
    url: `${origin}${path}`,
    brand: { '@type': 'Brand', name: brandUserText(game.name_en || name) },
    category: t.seoProductCategory,
  };
  if (range) {
    product.offers = {
      '@type': 'AggregateOffer',
      priceCurrency: 'USD',
      lowPrice: money(range.low),
      highPrice: money(range.high),
      offerCount: range.count,
      availability: 'https://schema.org/InStock',
      seller: { '@type': 'Organization', name: SITE_NAME },
    };
  }

  return {
    title: formatMessage(t.seoGamePageTitle, { game: name }),
    description,
    image,
    path,
    jsonLd: [product, breadcrumb(origin, [
      { name: t.home, path: '/' },
      { name: t.bottomNavGames || t.games, path: '/games' },
      { name, path },
    ])],
  };
}

export function findOfferBySlug(offers = [], token = '') {
  if (!token) return null;
  return offers.find((o) => getOfferSlug(o) === token)
    || offers.find((o) => String(o.id) === token)
    || null;
}

/** Meta + JSON-LD for /game/:slug/:offerSlug */
export function offerPageMeta(game, offer, origin) {
  const name = gameName(game);
  const pack = offerName(offer);
  const price = money(offer.price);
  const path = `/game/${encodeURIComponent(game.slug)}/${getOfferSlug(offer)}`;
  const description = formatMessage(t.seoOfferPageDescription, { pack, game: name, price });
  const image = absoluteImage(offer.image_url || game.image_url || game.logo_url, origin);

  const product = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: `${pack} — ${name}`,
    description,
    image,
    url: `${origin}${path}`,
    brand: { '@type': 'Brand', name: brandUserText(game.name_en || name) },
    category: t.seoProductCategory,
  };
  if (price) {
    product.offers = {
      '@type': 'Offer',
      priceCurrency: 'USD',
      price,
      availability: 'https://schema.org/InStock',
      url: `${origin}${path}`,
      seller: { '@type': 'Organization', name: SITE_NAME },
    };
  }

  return {
    title: formatMessage(t.seoOfferPageTitle, { pack, game: name }),
    description,
    image,
    path,
    jsonLd: [product, breadcrumb(origin, [
      { name: t.home, path: '/' },
      { name, path: `/game/${encodeURIComponent(game.slug)}` },
      { name: pack, path },
    ])],
  };
}

/** Crawlable links to every game for the home page <noscript> block. */
export function gameLinksHtml(games = [], origin) {
  const links = games
    .filter((g) => g?.slug)
    .map((g) => `<li><a href="${origin}/game/${encodeURIComponent(g.slug)}">${escapeXml(gameName(g))}</a></li>`)
    .join('');
  return links ? `<nav aria-label="${escapeXml(t.bottomNavGames || t.games || '')}"><ul>${links}</ul></nav>` : '';
}

export function fullTitle(title) {
  return title ? `${title} · ${SITE_NAME}` : SITE_NAME;
}
