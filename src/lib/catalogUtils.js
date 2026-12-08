import {
  getStorefrontGames,
  getStorefrontVoucherGames,
  isStorefrontGame,
} from './gameRegions';
import {
  CATALOG_SEGMENTS,
  VOUCHER_UI_TAGS,
  getGameCatalogSegment,
  isGiftCardGame,
  isGamingAccountGame,
} from './catalogSegments';

export {
  CATALOG_SEGMENTS,
  VOUCHER_UI_TAGS,
  getGameCatalogSegment,
  isGiftCardGame,
  isGamingAccountGame,
};

export function isVoucherGame(game) {
  return !!game && game.redemption_method === 'redeem_code';
}

export function isTopupGame(game) {
  if (!game) return false;
  return game.redemption_method === 'uid'
    || game.redemption_method === 'both'
    || (!game.redemption_method && !isVoucherGame(game));
}

/** Cart checkout cannot collect in-game player IDs — use Buy Now per top-up offer. */
export function cartRequiresPlayerUid(cart = [], games = []) {
  const gameById = new Map(games.map((g) => [String(g.id), g]));
  return cart.some((item) => {
    const game = gameById.get(String(item.game_id));
    if (!game) return false;
    return game.redemption_method === 'uid' || game.redemption_method === 'both';
  });
}

/**
 * Offers safe for cart multi-checkout: redeem codes / vouchers only.
 * UID / both top-ups need player fields → Buy Now path only.
 */
export function isCartEligibleOffer(offer, games = []) {
  if (!offer?.id) return false;
  if (offer.active === false) return false;
  const price = parseFloat(offer.price);
  if (!Number.isFinite(price) || price <= 0) return false;

  const gameById = new Map(games.map((g) => [String(g.id), g]));
  const game = gameById.get(String(offer.game_id));
  if (!game) {
    // No game row: allow only if offer looks like a pure voucher (no top-up flags)
    return offer.g2bulk_type === 'voucher' || offer.requires_player_id !== true;
  }
  if (game.active === false) return false;
  // Store-delivered products ask the customer their own questions → Buy Now path only
  if (game.delivery_mode === 'manual') return false;
  // Top-up / dual products need player id at buy time
  if (game.redemption_method === 'uid' || game.redemption_method === 'both') {
    return false;
  }
  return true;
}

export function filterCartEligibleItems(cart = [], games = []) {
  return (cart || []).filter((item) => isCartEligibleOffer(item, games));
}

export function getVoucherGames(games = []) {
  return getStorefrontVoucherGames(games);
}

/** All G2Bulk voucher categories (gift cards + platform brands) — single storefront lane */
export function getCatalogVoucherGames(games = []) {
  return getStorefrontVoucherGames(games);
}

export function getGiftCardGames(games = []) {
  return getStorefrontVoucherGames(games).filter((game) => isGiftCardGame(game));
}

export function getGamingAccountGames(games = []) {
  return getStorefrontVoucherGames(games).filter((game) => isGamingAccountGame(game));
}

export function filterVoucherGamesBySegment(games = [], filter = 'all') {
  if (filter === 'platform') {
    return games.filter((game) => isGamingAccountGame(game));
  }
  if (filter === 'game') {
    return games.filter((game) => isGiftCardGame(game));
  }
  return games;
}

export function getTopupGames(games = []) {
  return getStorefrontGames(games).filter((game) => isTopupGame(game) && game.active !== false);
}

/** Top-up games visible on the storefront — excludes titles with zero active offers. */
export function getVisibleTopupGames(games = [], offers = [], { isAdmin = false } = {}) {
  const topups = getTopupGames(games);
  if (isAdmin) return topups;
  const gamesWithOffers = new Set();
  for (const offer of offers) {
    if (offer && offer.active !== false && offer.game_id) {
      gamesWithOffers.add(offer.game_id);
    }
  }
  return topups.filter((game) => gamesWithOffers.has(game.id));
}

export function countActiveOffers(gameId, offers = []) {
  if (!gameId) return 0;
  return offers.filter((offer) => offer.game_id === gameId && offer.active !== false).length;
}

export function resolveOfferCatalogType(offer, games = []) {
  if (!offer) return 'topup';
  if (offer.g2bulk_type === 'voucher') return 'gift_code';
  if (offer.g2bulk_type === 'topup') return 'topup';

  const game = games.find((row) => row.id === offer.game_id);
  if (game?.redemption_method === 'redeem_code') return 'gift_code';
  return 'topup';
}

/** Admin + overview stats — separates UID top-up packs from instant gift codes. */
export function getCatalogOfferStats(offers = [], games = []) {
  let topupPacks = 0;
  let giftCodes = 0;
  const gamesById = new Map(games.map((row) => [row.id, row]));

  offers.forEach((offer) => {
    if (offer.active === false) return;
    let type = 'topup';
    if (offer.g2bulk_type === 'voucher') type = 'gift_code';
    else if (offer.g2bulk_type !== 'topup') {
      const game = gamesById.get(offer.game_id);
      if (game?.redemption_method === 'redeem_code') type = 'gift_code';
    }
    if (type === 'gift_code') {
      giftCodes += 1;
    } else {
      topupPacks += 1;
    }
  });

  return {
    games: getVisibleTopupGames(games, offers).length,
    topupPacks,
    giftCodes,
    totalPacks: topupPacks + giftCodes,
  };
}

export function offerBelongsToCatalog(offer, games = [], {
  vouchers = true,
  topups = true,
  giftCards = true,
  gamingAccounts = true,
} = {}) {
  if (!offer?.game_id) return false;
  const game = games.find((row) => row.id === offer.game_id);
  if (!game || !isStorefrontGame(game) || game.active === false) return false;
  if (isVoucherGame(game)) {
    if (!vouchers) return false;
    const segment = getGameCatalogSegment(game);
    if (segment === VOUCHER_UI_TAGS.gamingAccount) return gamingAccounts;
    if (segment === VOUCHER_UI_TAGS.giftCard) return giftCards;
    return vouchers;
  }
  return topups;
}