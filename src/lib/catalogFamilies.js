import { getGameBaseMeta } from './gameRegions';
import { brandUserText } from './branding';

/**
 * Home catalogue: one tile per product family. Regional copies of the same
 * game or card (Freefire (Brazil), Freefire (Europe)… / Steam India, Steam
 * Turkey…) share a tile; tapping it lists the regions. Grouping uses the same
 * name parser as the rest of the store (getGameBaseMeta), so nothing new has to
 * be maintained by the admin. Order follows the input (the admin's order).
 */

const TRAILING_PAREN = /\s*[(（[][^)）\]]*[)）\]]\s*$/;

/** Places the shared name parser misses in supplier names ("Steam HongKong", "PSN South Africa"). */
const EXTRA_PLACES = new Map([
  ['south africa', 'South Africa'],
  ['hongkong', 'Hong Kong'],
  ['hong kong', 'Hong Kong'],
  ['poland', 'Poland'],
  ['hungary', 'Hungary'],
]);

/**
 * "Steam South Korea" parses as base "Steam South" + region Korea, and
 * "Steam HongKong" as a product of its own. Fold such a family into the one
 * whose name it extends (same lane) when the extra words are a place, so all
 * Steam regions share one tile. Real separate products ("Mobile Legends
 * Special", "Arena Breakout Infinite") have no place in them and stay apart.
 */
function foldRegionalFamilies(families) {
  const folded = new Set();
  for (const family of families) {
    const name = family.baseName.toLowerCase();
    const regional = family.members.every((member) => member.region !== 'Global');
    // Longest parent name first; take the first one the extra words fit.
    const candidates = families
      .filter((other) => other !== family && other.kind === family.kind && !folded.has(other)
        && name.startsWith(`${other.baseName.toLowerCase()} `))
      .sort((a, b) => b.baseName.length - a.baseName.length);
    let parent = null;
    let place = null;
    for (const candidate of candidates) {
      place = EXTRA_PLACES.get(name.slice(candidate.baseName.length + 1).trim()) || null;
      if (place || regional) {
        parent = candidate;
        break;
      }
    }
    if (!parent) continue;
    for (const member of family.members) {
      parent.members.push(member.region === 'Global' && place ? { ...member, region: place } : member);
    }
    folded.add(family);
  }
  return folded.size ? families.filter((family) => !folded.has(family)) : families;
}

function cleanName(value = '') {
  return brandUserText(String(value || '').trim());
}

/** Price the customer pays from, across active offers (null when none). */
export function lowestOfferPrice(offers = []) {
  let low = null;
  for (const offer of offers) {
    if (!offer || offer.active === false) continue;
    const price = Number.parseFloat(offer.price);
    if (Number.isFinite(price) && price > 0 && (low == null || price < low)) low = price;
  }
  return low;
}

/**
 * @param {Array<{game: object, kind: 'topup'|'voucher'}>} entries  products in display order
 * @param {Map<string, object[]>} offersByGameId  active offers per game id
 * @param {{groupRegions?: boolean}} options  groupRegions=false keeps one tile per product
 * @returns {Array} families in first-appearance order
 */
export function buildCatalogFamilies(entries = [], offersByGameId = new Map(), { groupRegions = true } = {}) {
  const byKey = new Map();
  const families = [];
  entries.forEach(({ game, kind }) => {
    if (!game?.id) return;
    const meta = getGameBaseMeta(game);
    const baseName = groupRegions
      ? cleanName(meta.baseName || game.name_en || game.name_ar)
      : cleanName(game.name_en || game.name_ar || meta.baseName);
    const key = groupRegions ? `${kind}:${baseName.toLowerCase()}` : `${kind}:${game.id}`;
    const offers = offersByGameId.get(game.id) || [];
    const member = {
      game,
      region: meta.regionLabel || 'Global',
      packs: offers.length,
      from: lowestOfferPrice(offers),
    };
    let family = byKey.get(key);
    if (!family) {
      family = { key, kind, baseName, order: families.length, members: [] };
      byKey.set(key, family);
      families.push(family);
    }
    family.members.push(member);
  });

  return (groupRegions ? foldRegionalFamilies(families) : families).map((family, order) => {
    const { members } = family;
    const prices = members.map((m) => m.from).filter((p) => p != null);
    return {
      ...family,
      order,
      cover: members[0].game,
      packs: members.reduce((sum, m) => sum + m.packs, 0),
      from: prices.length ? Math.min(...prices) : null,
      regionCount: new Set(members.map((m) => m.region)).size,
      ids: members.map((m) => m.game.id),
    };
  });
}

/** Tile title: the admin's Arabic name when one was set, else the shared base name. */
export function familyDisplayName(family, lang = 'ar') {
  const first = family?.members?.[0]?.game;
  if (!first) return '';
  const localized = cleanName(lang === 'ar' ? first.name_ar : first.name_en);
  const english = cleanName(first.name_en);
  if (!localized || localized === english) return family.baseName;
  if (family.members.length === 1) return localized;
  return localized.replace(TRAILING_PAREN, '').trim() || family.baseName;
}

function normalize(value = '') {
  return String(value || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[ً-ٰٟ]/g, '') // Arabic diacritics
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Text a search box matches against: names (both languages), regions, slugs. */
export function familyHaystack(family, regionName = (r) => r) {
  const parts = [family.baseName];
  for (const { game, region } of family.members) {
    parts.push(game.name_en, game.name_ar, game.slug, region, regionName(region));
  }
  return normalize(parts.filter(Boolean).join(' '));
}

export function matchesQuery(haystack, query) {
  const words = normalize(query).split(' ').filter(Boolean);
  return words.every((word) => haystack.includes(word));
}

/**
 * Sorted copy. 'featured' keeps the admin's order; 'name' is A–Z by the shown
 * name; 'price' is lowest starting price first (no price last). Favourites
 * always come first when `isFavorite` is given.
 */
export function sortFamilies(families, sort = 'featured', { lang = 'ar', isFavorite = null } = {}) {
  const list = [...families];
  if (sort === 'name') {
    const collator = new Intl.Collator(lang === 'ar' ? 'ar' : 'en', { sensitivity: 'base', numeric: true });
    list.sort((a, b) => collator.compare(familyDisplayName(a, lang), familyDisplayName(b, lang)));
  } else if (sort === 'price') {
    list.sort((a, b) => (a.from ?? Infinity) - (b.from ?? Infinity) || a.order - b.order);
  } else {
    list.sort((a, b) => a.order - b.order);
  }
  if (!isFavorite) return list;
  const favs = list.filter(isFavorite);
  return favs.length ? [...favs, ...list.filter((f) => !isFavorite(f))] : list;
}
