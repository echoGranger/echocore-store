import { useEffect, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import SaleOfferCard from '../components/ui/SaleOfferCard';
import CatalogGrid from '../components/catalog/CatalogGrid';
import { getAllStorefrontProducts, getDisplayGameForOffer, offerBelongsToStorefront } from '../lib/gameRegions';
import { pickTopBoughtOffers } from '../lib/customerReviews';
import { fetchBestsellingOfferRanks } from '../lib/bestsellingOffers';
import { useOfferAffordability } from '../lib/offerAffordability';

const PAGE_LIMIT = 50;

export default function SuggestedOffersView({
  games = [],
  offers = [],
  t = {},
  lang = 'en',
  onSelectOffer,
  onBuyNow,
  onAddToCart,
  addToCart,
  onEditOffer,
  isAdmin = false,
}) {
  const handleAddToCart = onAddToCart || addToCart;
  const [ranks, setRanks] = useState([]);
  const [loadingRanks, setLoadingRanks] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoadingRanks(true);
    fetchBestsellingOfferRanks(PAGE_LIMIT).then((rows) => {
      if (!cancelled) {
        setRanks(Array.isArray(rows) ? rows : []);
        setLoadingRanks(false);
      }
    });
    return () => { cancelled = true; };
  }, []);

  const gamesById = useMemo(() => new Map((games || []).map((g) => [g.id, g])), [games]);
  const storefrontIds = useMemo(
    () => new Set(getAllStorefrontProducts(games).map((g) => g.id)),
    [games],
  );

  const pool = useMemo(
    () => (offers || []).filter((offer) => offerBelongsToStorefront(offer, games, storefrontIds)),
    [offers, games, storefrontIds],
  );

  const suggested = useMemo(
    () => pickTopBoughtOffers(pool, ranks, PAGE_LIMIT).filter((offer) => (
      !!getDisplayGameForOffer(offer, games, gamesById)
    )),
    [pool, ranks, games, gamesById],
  );

  const { unaffordable } = useOfferAffordability(suggested);

  return (
    <div className="max-w-7xl mx-auto">
      <div className="mb-6 sm:mb-8">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 mb-2">
          <h1 className="sale-offers-page-title text-2xl sm:text-3xl md:text-4xl font-black">
            {t.suggestedOffersPageTitle || t.suggestedOffers || 'Suggested offers'}
          </h1>
          <span className="sale-offers-deals-pill px-3 py-1 text-xs font-bold rounded-full">
            {t.mostBought || 'Top sellers'}
          </span>
        </div>
        <p className="text-sm sm:text-base text-[var(--text-secondary)]">
          {t.suggestedOffersPageDesc || t.bestDiscounts}
        </p>
      </div>

      <CatalogGrid
        loading={loadingRanks && suggested.length === 0}
        count={suggested.length}
        emptyIcon={Sparkles}
        emptyTitle={t.noSuggestedOffers || t.noSaleOffers}
        skeletonHeight="h-[320px]"
        variant="offers"
      >
        {suggested.map((offer) => {
          const game = getDisplayGameForOffer(offer, games, gamesById);
          return (
            <SaleOfferCard
              key={offer.id}
              offer={offer}
              game={game}
              t={t}
              lang={lang}
              onSelectOffer={onSelectOffer}
              onBuyNow={onBuyNow}
              onAddToCart={handleAddToCart}
              onEditOffer={onEditOffer}
              isAdmin={isAdmin}
              unaffordable={unaffordable.has(String(offer.id))}
            />
          );
        })}
      </CatalogGrid>
    </div>
  );
}
