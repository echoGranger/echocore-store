import { describe, expect, it } from 'vitest';
import {
  buildCatalogFamilies,
  familyDisplayName,
  familyHaystack,
  lowestOfferPrice,
  matchesQuery,
  sortFamilies,
} from './catalogFamilies';

const game = (id, name_en, extra = {}) => ({ id, slug: id, name_en, name_ar: name_en, ...extra });
const offers = (...prices) => prices.map((price, i) => ({ id: `o${i}`, price, active: true }));

describe('buildCatalogFamilies', () => {
  const entries = [
    { kind: 'topup', game: game('ff-eu', 'Freefire (Europe)') },
    { kind: 'topup', game: game('pubg', 'PUBG Mobile') },
    { kind: 'topup', game: game('ff-br', 'Freefire (Brazil)') },
    { kind: 'voucher', game: game('steam-in', 'Steam India', { redemption_method: 'redeem_code' }) },
    { kind: 'voucher', game: game('steam-tr', 'Steam Turkey', { redemption_method: 'redeem_code' }) },
  ];
  const byGame = new Map([
    ['ff-eu', offers('2.50', '0.90')],
    ['ff-br', offers('0.40')],
    ['pubg', offers('1.10')],
    ['steam-in', offers('5')],
    ['steam-tr', []],
  ]);
  const families = buildCatalogFamilies(entries, byGame);

  it('groups regional copies into one family, in first-appearance order', () => {
    expect(families.map((f) => f.baseName)).toEqual(['Freefire', 'PUBG Mobile', 'Steam']);
    expect(families[0].ids).toEqual(['ff-eu', 'ff-br']);
    expect(families[0].members.map((m) => m.region)).toEqual(['Europe', 'Brazil']);
    expect(families[2].kind).toBe('voucher');
  });

  it('keeps one tile per product, with its full name, when grouping is off', () => {
    const flat = buildCatalogFamilies(entries, byGame, { groupRegions: false });
    expect(flat.map((f) => f.baseName)).toEqual([
      'Freefire (Europe)', 'PUBG Mobile', 'Freefire (Brazil)', 'Steam India', 'Steam Turkey',
    ]);
    expect(flat.every((f) => f.members.length === 1)).toBe(true);
  });

  it('adds up packs and keeps the lowest starting price', () => {
    expect(families[0].packs).toBe(3);
    expect(families[0].from).toBe(0.4);
    expect(families[0].regionCount).toBe(2);
    expect(families[2].from).toBe(5);
  });

  it('sorts by name, by price, and puts favourites first', () => {
    expect(sortFamilies(families, 'price').map((f) => f.baseName)).toEqual(['Freefire', 'PUBG Mobile', 'Steam']);
    expect(sortFamilies(families, 'name', { lang: 'en' }).map((f) => f.baseName)).toEqual(['Freefire', 'PUBG Mobile', 'Steam']);
    const favIds = new Set(['steam-tr']);
    const isFavorite = (f) => f.ids.some((id) => favIds.has(id));
    expect(sortFamilies(families, 'featured', { isFavorite }).map((f) => f.baseName)).toEqual(['Steam', 'Freefire', 'PUBG Mobile']);
  });

  it('searches names, regions and translated region names', () => {
    const regionName = (r) => (r === 'Brazil' ? 'البرازيل' : r);
    expect(matchesQuery(familyHaystack(families[0], regionName), 'free brazil')).toBe(true);
    expect(matchesQuery(familyHaystack(families[0], regionName), 'البرازيل')).toBe(true);
    expect(matchesQuery(familyHaystack(families[0], regionName), 'steam')).toBe(false);
  });
});

describe('regional families the name parser misses', () => {
  it('folds place-only extras into the parent, keeps real separate products apart', () => {
    const v = (id, name) => ({ kind: 'voucher', game: game(id, name, { redemption_method: 'redeem_code' }) });
    const t = (id, name) => ({ kind: 'topup', game: game(id, name) });
    const families = buildCatalogFamilies([
      v('st-in', 'Steam India'),
      v('st-hk', 'Steam HongKong'),
      v('st-kr', 'Steam South Korea'),
      v('st-za', 'Steam South Africa'),
      v('psn-za', 'PSN South Africa'),
      t('ml', 'Mobile Legends'),
      t('ml-sp', 'Mobile Legends Special'),
      t('ml-us', 'Mobile Legends United States (North America)'),
    ]);
    expect(families.map((f) => f.baseName)).toEqual(['Steam', 'PSN South Africa', 'Mobile Legends', 'Mobile Legends Special']);
    expect(families[0].members.map((m) => m.region)).toEqual(['India', 'Hong Kong', 'Korea', 'South Africa']);
    expect(families[2].members.map((m) => m.game.id)).toEqual(['ml', 'ml-us']);
    expect(families.map((f) => f.order)).toEqual([0, 1, 2, 3]);
  });
});

describe('familyDisplayName', () => {
  it('uses the admin Arabic name when one was set, else the base name', () => {
    const [plain] = buildCatalogFamilies([{ kind: 'topup', game: game('a', 'Genshin Impact') }]);
    expect(familyDisplayName(plain, 'ar')).toBe('Genshin Impact');
    const [custom] = buildCatalogFamilies([
      { kind: 'topup', game: game('b', 'Freefire (Europe)', { name_ar: 'فري فاير (أوروبا)' }) },
      { kind: 'topup', game: game('c', 'Freefire (Brazil)', { name_ar: 'فري فاير (البرازيل)' }) },
    ]);
    expect(familyDisplayName(custom, 'ar')).toBe('فري فاير');
    expect(familyDisplayName(custom, 'en')).toBe('Freefire');
  });
});

describe('lowestOfferPrice', () => {
  it('ignores inactive, zero and broken prices', () => {
    expect(lowestOfferPrice([{ price: 0 }, { price: 'x' }, { price: 3, active: false }, { price: '1.25' }])).toBe(1.25);
    expect(lowestOfferPrice([])).toBeNull();
  });
});
