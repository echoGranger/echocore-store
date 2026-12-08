import { describe, expect, it } from 'vitest';
import {
  absoluteImage,
  escapeXml,
  findOfferBySlug,
  gameLinksHtml,
  gamePageMeta,
  jsonLd,
  offerPageMeta,
  sitemapXml,
} from './seo.js';

const ORIGIN = 'https://echocore412.com';
const game = {
  id: 'g1',
  slug: 'pubgm',
  name_en: 'PUBG Mobile',
  name_ar: 'PUBG Mobile',
  image_url: 'https://echocore412.com/game-covers/pubgm.webp',
};
const offers = [
  { id: '97333762-aaaa', name_en: 'Prime (1 Month)', price: 0.94 },
  { id: '11111111-bbbb', name_en: '60 UC', price: 1.2 },
  { id: '22222222-cccc', name_en: '8100 UC', price: 99.5 },
];

describe('gamePageMeta', () => {
  it('builds title, description with live prices, and Product JSON-LD', () => {
    const meta = gamePageMeta(game, offers, ORIGIN);
    expect(meta.title).toContain('PUBG Mobile');
    expect(meta.description).toContain('3');
    expect(meta.description).toContain('0.94');
    expect(meta.path).toBe('/game/pubgm');
    const [product, crumbs] = meta.jsonLd;
    expect(product.offers).toMatchObject({ '@type': 'AggregateOffer', lowPrice: '0.94', highPrice: '99.50', offerCount: 3 });
    expect(crumbs.itemListElement).toHaveLength(3);
  });

  it('works without offers (no AggregateOffer)', () => {
    const meta = gamePageMeta(game, [], ORIGIN);
    expect(meta.jsonLd[0].offers).toBeUndefined();
  });

  it('never exposes supplier image hosts', () => {
    const meta = gamePageMeta({ ...game, image_url: 'https://api.g2bulk.com/images/pubgm.png' }, offers, ORIGIN);
    expect(meta.image).toBe(`${ORIGIN}/og-image.jpg`);
  });
});

describe('offer pages', () => {
  it('finds an offer by its URL slug', () => {
    expect(findOfferBySlug(offers, 'prime-1-month-97333762')?.id).toBe('97333762-aaaa');
    expect(findOfferBySlug(offers, 'nope-123')).toBeNull();
  });

  it('builds a single Offer with the customer price', () => {
    const meta = offerPageMeta(game, offers[0], ORIGIN);
    expect(meta.path).toBe('/game/pubgm/prime-1-month-97333762');
    expect(meta.jsonLd[0].offers).toMatchObject({ '@type': 'Offer', price: '0.94', priceCurrency: 'USD' });
  });
});

describe('sitemap and links', () => {
  it('lists static routes and every game', () => {
    const xml = sitemapXml([game, { slug: 'genshin' }], ORIGIN);
    expect(xml).toContain(`<loc>${ORIGIN}/</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/game/pubgm</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/game/genshin</loc>`);
    expect(xml).not.toContain('/checkout');
  });

  it('escapes names in crawlable links and JSON-LD', () => {
    expect(gameLinksHtml([{ slug: 'x', name_en: '<b>X</b>' }], ORIGIN)).toContain('&lt;b&gt;X&lt;/b&gt;');
    expect(jsonLd({ a: '</script><script>' })).not.toContain('</script>');
    expect(escapeXml('a&b')).toBe('a&amp;b');
  });
});

describe('absoluteImage', () => {
  it('moves our own www-hosted art to the canonical origin', () => {
    expect(absoluteImage('https://www.echocore412.com/game-covers/a.webp', ORIGIN))
      .toBe('https://echocore412.com/game-covers/a.webp');
  });

  it('keeps other hosts, makes paths absolute, and replaces supplier art', () => {
    expect(absoluteImage('https://cdn.example.com/a.png', ORIGIN)).toBe('https://cdn.example.com/a.png');
    expect(absoluteImage('/game-covers/a.webp', ORIGIN)).toBe('https://echocore412.com/game-covers/a.webp');
    expect(absoluteImage('https://api.g2bulk.com/x.png', ORIGIN)).toBe('https://echocore412.com/og-image.jpg');
    expect(absoluteImage('', ORIGIN)).toBe('https://echocore412.com/og-image.jpg');
  });
});
