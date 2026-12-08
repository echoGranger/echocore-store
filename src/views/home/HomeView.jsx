import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Eye, EyeOff, Gamepad2, Ticket } from 'lucide-react';
import ProductCarousel from './ProductCarousel';
import SaleOfferCard from '../../components/ui/SaleOfferCard';
import HomeGameCard from '../../components/ui/HomeGameCard';
import CustomerReviewsSection from './CustomerReviewsSection';
import SocialLinksHomeSection from '../../components/home/SocialLinksHomeSection';
import TrustStrip from '../../components/home/TrustStrip';
import RecentPurchasesTicker from '../../components/home/RecentPurchasesTicker';
import BuyAgainStrip from '../../components/home/BuyAgainStrip';
import HomeContactFab from '../../components/home/HomeContactFab';
import HomeExpandableGrid from '../../components/home/HomeExpandableGrid';
import AdminAddCard from '../../components/admin/AdminAddCard';
import {
  getAllStorefrontProducts,
  getDisplayGameForOffer,
  getStorefrontManualProducts,
  offerBelongsToStorefront,
} from '../../lib/gameRegions';
import { useCategories } from '../../hooks/useCategories';
import { useActiveEvent } from '../../hooks/useActiveEvent';
import EventBanner from '../../components/events/EventBanner';
import EventDecor from '../../components/events/EventDecor';
import { getEventArt, getEventOptions, orderGamesForEvent } from '../../lib/storeEvents';
import { getCarouselGames, resolveCarouselLogo } from '../../lib/carouselUtils';
import {
  getCatalogVoucherGames,
  getVisibleTopupGames,
} from '../../lib/catalogUtils';
import { pickTopBoughtOffers } from '../../lib/customerReviews';
import { fetchBestsellingOfferRanks } from '../../lib/bestsellingOffers';
import { useOfferAffordability } from '../../lib/offerAffordability';
import { brandUserText } from '../../lib/branding';
import { getGameMarketingDescription } from '../../lib/gameDescriptions';
import {
  DEFAULT_HOME_LAYOUT,
  getHomeSectionPagePath,
  getSectionLabel,
  normalizeHomeLayout,
} from '../../lib/homeLayout';
import { getSaleOffers } from '../../lib/saleOffers';
import {
  HOME_GRID_DENSE,
  HOME_GRID_VOUCHER,
  skeletonCountForWidth,
} from '../../lib/homeExpandableGrid';

function stripPlainText(value = '') {
  return String(value)
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveCarouselDescription(game, games = [], offers = [], t = {}) {
  const marketingEn = getGameMarketingDescription(game, 'en', games, offers, t);
  const marketingAr = getGameMarketingDescription(game, 'ar', games, offers, t);
  if (marketingEn || marketingAr) {
    return {
      description_en: stripPlainText(marketingEn),
      description_ar: stripPlainText(marketingAr || marketingEn),
    };
  }

  const en = stripPlainText(game.description_en || '');
  const ar = stripPlainText(game.description_ar || '');
  return {
    description_en: brandUserText(en),
    description_ar: brandUserText(ar || en),
  };
}

function pickSaleOffers(offers, limit = 8) {
  const cap = Math.max(1, Math.min(10, Number(limit) || 8));
  return getSaleOffers(offers).slice(0, cap);
}

function denseGridSkeleton() {
  const count = skeletonCountForWidth(typeof window !== 'undefined' ? window.innerWidth : 1024, 'dense');
  return (
    <div className={`${HOME_GRID_DENSE}`}>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="card flex flex-col overflow-hidden bg-[var(--bg-surface)] border border-[var(--border)] rounded-2xl"
        >
          <div className="sk-block aspect-[16/10] sm:aspect-[4/3] bg-[var(--bg-elevated)]" />
          <div className="p-3 sm:p-3.5 flex flex-col gap-2 flex-1">
            <div className="sk-block h-3.5 bg-[var(--bg-elevated)] rounded-md" />
            <div className="sk-block h-3 bg-[var(--bg-elevated)] rounded-md w-3/4" />
            <div className="sk-block h-3 bg-[var(--bg-elevated)] rounded-md w-1/2 mt-auto" />
          </div>
        </div>
      ))}
    </div>
  );
}

function voucherGridSkeleton() {
  const count = skeletonCountForWidth(typeof window !== 'undefined' ? window.innerWidth : 1024, 'voucher');
  return (
    <div className={`${HOME_GRID_VOUCHER}`}>
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="card flex flex-col overflow-hidden bg-[var(--bg-surface)] border border-[var(--border)]"
        >
          <div className="sk-block aspect-[16/10] sm:aspect-[4/3] bg-[var(--bg-elevated)]" />
          <div className="p-4 flex flex-col gap-2.5">
            <div className="sk-block h-4 bg-[var(--bg-elevated)] rounded-md w-2/3" />
            <div className="sk-block h-3 bg-[var(--bg-elevated)] rounded-md w-1/2" />
            <div className="sk-block h-8 bg-[var(--bg-elevated)] rounded-lg mt-2" />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function HomeView({
  t = {},
  lang,
  games = [],
  offers = [],
  loading = false,
  addToCart,
  onSelectGame,
  onSelectOffer,
  onEditOffer,
  onEditGame,
  onAddGame,
  onAddOffer,
  onManageCarousel,
  onPickCarouselGame,
  onMoveCarouselGame,
  onBuyNow,
  isAdmin = false,
  isAdminUser = false,
  homePreviewAsUser = false,
  onToggleHomePreview,
  homeLayout = DEFAULT_HOME_LAYOUT,
  reviews = [],
  user = null,
  onReviewSubmitted,
}) {
  const navigate = useNavigate();
  const storeEvent = useActiveEvent();
  const eventOptions = getEventOptions(storeEvent);
  const [bestsellerRanks, setBestsellerRanks] = useState([]);

  const layout = useMemo(() => normalizeHomeLayout(homeLayout), [homeLayout]);
  // Games + Vouchers share one section with a two-button switch (games first).
  const hasLaneTabs = useMemo(
    () => layout.some((s) => s.type === 'games' && s.enabled)
      && layout.some((s) => s.type === 'gift_cards' && s.enabled),
    [layout],
  );
  const [homeLane, setHomeLane] = useState('games');

  useEffect(() => {
    let cancelled = false;
    fetchBestsellingOfferRanks(10).then((rows) => {
      if (!cancelled) setBestsellerRanks(Array.isArray(rows) ? rows : []);
    });
    return () => { cancelled = true; };
  }, []);

  const gamesById = useMemo(
    () => new Map((games || []).map((g) => [g.id, g])),
    [games],
  );

  const storefrontGameIds = useMemo(
    () => new Set(getAllStorefrontProducts(games).map((g) => g.id)),
    [games],
  );

  const offersByGameId = useMemo(() => {
    const map = new Map();
    for (const offer of offers || []) {
      if (!offer || offer.active === false || !offer.game_id) continue;
      let list = map.get(offer.game_id);
      if (!list) {
        list = [];
        map.set(offer.game_id, list);
      }
      list.push(offer);
    }
    return map;
  }, [offers]);

  // While an event runs, the products it lists come first (the saved order is untouched).
  const topupGames = useMemo(
    () => orderGamesForEvent(getVisibleTopupGames(games, offers, { isAdmin }), storeEvent),
    [games, offers, isAdmin, storeEvent],
  );

  const topupGamesWithStats = useMemo(() => topupGames.map((game) => {
    const activeOffers = offersByGameId.get(game.id) || [];
    const description = getGameMarketingDescription(game, lang, [game], activeOffers, t);
    return {
      ...game,
      packCount: activeOffers.length,
      marketingDescription: description,
    };
  }), [topupGames, offersByGameId, lang, t]);

  const voucherGames = useMemo(
    () => getCatalogVoucherGames(games)
      .map((game) => ({ ...game, offerCount: (offersByGameId.get(game.id) || []).length }))
      .filter((game) => game.offerCount > 0 || game.catalog_source === 'live' || isAdmin)
      .sort((a, b) => {
        const nameA = String(a.name_en || a.name_ar || '').toLowerCase();
        const nameB = String(b.name_en || b.name_ar || '').toLowerCase();
        return nameA.localeCompare(nameB);
      }),
    [games, offersByGameId, isAdmin],
  );

  // Products the store delivers itself: one home section per category marked "show on home",
  // plus one "Store products" section for the rest that have no category.
  const categories = useCategories();
  const storeSections = useMemo(() => {
    const products = getStorefrontManualProducts(games)
      .map((game) => {
        const gameOffers = offersByGameId.get(game.id) || [];
        return {
          ...game,
          offerCount: gameOffers.length,
          marketingDescription: getGameMarketingDescription(game, lang, [game], gameOffers, t),
        };
      })
      .filter((game) => game.offerCount > 0 || isAdmin);
    if (products.length === 0) return [];
    const activeIds = new Set(categories.map((cat) => cat.id));
    const sections = categories
      .filter((cat) => cat.show_on_home)
      .map((cat) => ({
        section: {
          id: `store-${cat.slug}`,
          type: 'store_products',
          title_ar: cat.name_ar,
          title_en: cat.name_en,
          path: `/store/${cat.slug}`,
          subtitle: (lang === 'ar' ? cat.description_ar : cat.description_en) || '',
        },
        items: products.filter((game) => game.category_id === cat.id),
      }))
      .filter((row) => row.items.length > 0);
    const loose = products.filter((game) => !game.category_id || !activeIds.has(game.category_id));
    if (loose.length > 0) {
      sections.push({
        section: {
          id: 'store-products',
          type: 'store_products',
          title_ar: t.storeProductsTitle,
          title_en: t.storeProductsTitle,
          path: '/store',
          subtitle: t.storeProductsDesc,
        },
        items: loose,
      });
    }
    return sections;
  }, [games, offersByGameId, categories, isAdmin, lang, t]);

  const offersWithGames = useMemo(
    () => offers.filter((offer) => offerBelongsToStorefront(offer, games, storefrontGameIds)),
    [offers, games, storefrontGameIds],
  );

  const suggestedOffersMap = useMemo(() => {
    const map = new Map();
    layout.forEach((section) => {
      if (section.type === 'suggested_offers' && section.enabled) {
        map.set(
          section.id,
          pickTopBoughtOffers(
            offersWithGames,
            bestsellerRanks,
            section.limit ?? 10,
          ),
        );
      }
    });
    return map;
  }, [layout, offersWithGames, bestsellerRanks]);

  const saleOffersMap = useMemo(() => {
    const map = new Map();
    layout.forEach((section) => {
      if (section.type === 'sale_offers' && section.enabled) {
        map.set(section.id, pickSaleOffers(offersWithGames, section.limit ?? 8));
      }
    });
    return map;
  }, [layout, offersWithGames]);

  // Which offers are actually shown on home (sale + suggested + picks) so we
  // only ask the edge function about those when painting the red "can't buy" dots.
  const homeOfferIds = useMemo(() => {
    const ids = new Set();
    saleOffersMap.forEach((list) => list.forEach((offer) => ids.add(String(offer.id))));
    suggestedOffersMap.forEach((list) => list.forEach((offer) => ids.add(String(offer.id))));
    layout.forEach((section) => {
      if (section.type === 'offer_picks') {
        (section.offer_ids || []).forEach((id) => ids.add(String(id)));
      }
    });
    return [...ids];
  }, [layout, saleOffersMap, suggestedOffersMap]);
  const { unaffordable } = useOfferAffordability(homeOfferIds.map((id) => ({ id })));

  // Include top-up games + redeem codes pinned to the carousel
  const carouselGames = orderGamesForEvent(getCarouselGames(games), storeEvent);

  const carouselItems = carouselGames.map((g) => {
    const descriptions = resolveCarouselDescription(g, games, offers, t);
    return {
      id: g.id,
      name_en: g.name_en,
      name_ar: g.name_ar,
      image_url: g.image_url,
      logo_url: resolveCarouselLogo(g, games),
      description_en: descriptions.description_en,
      description_ar: descriptions.description_ar,
      carousel_focus_x: g.carousel_focus_x ?? 50,
      carousel_focus_y: g.carousel_focus_y ?? 50,
      carousel_badge_en: g.carousel_badge_en || null,
      carousel_badge_ar: g.carousel_badge_ar || null,
      category: 'games',
      price: 0,
    };
  });
  // The running event gets the first slide (customer view only: admin slide tools are per game).
  if (storeEvent && !isAdmin && eventOptions.carouselSlide !== false) {
    carouselItems.unshift({
      id: `event-${storeEvent.id}`,
      isEvent: true,
      name_en: storeEvent.title_en,
      name_ar: storeEvent.title_ar,
      image_url: getEventArt(storeEvent),
      logo_url: '/events/icon.svg',
      description_en: storeEvent.description_en || '',
      description_ar: storeEvent.description_ar || '',
      carousel_focus_x: lang === 'ar' ? 22 : 78,
      carousel_focus_y: 42,
      carousel_badge_en: storeEvent.badge_en || null,
      carousel_badge_ar: storeEvent.badge_ar || null,
      category: 'games',
      price: 0,
    });
  }

  const renderSectionHeading = (section) => {
    const title = getSectionLabel(section, lang);
    const pagePath = getHomeSectionPagePath(section);

    return (
      <div className="home-section-header mb-5 sm:mb-6">
        <div className="home-section-header__row">
          {pagePath ? (
            <button
              type="button"
              className="home-section-view-all"
              onClick={() => navigate(pagePath)}
            >
              <span>{t.viewSectionPage || t.viewAll || 'View section'}</span>
              <ArrowRight className="home-section-view-all__arrow" aria-hidden="true" />
            </button>
          ) : (
            <span className="home-section-header__spacer" aria-hidden="true" />
          )}
          <h2 className="section-heading home-section-header__title">
            <span className="games-section-title text-xl md:text-2xl font-bold">{title}</span>
          </h2>
          <span className="home-section-header__spacer" aria-hidden="true" />
        </div>
        <div className="games-section-divider h-px w-10 mx-auto mt-2" />
      </div>
    );
  };

  const renderSectionSubtitle = (text) => (
    text ? (
      <p className="text-center text-sm text-[var(--text-muted)] -mt-2 mb-6 max-w-2xl mx-auto px-4">
        {text}
      </p>
    ) : null
  );

  const renderSectionBlock = (section, _style, subtitle, content) => {
    if (!content) return null;
    // All home content sections share the same shell (paired with games)
    return (
      <div className="home-section games-section home-games-section">
        {section && renderSectionHeading(section)}
        {renderSectionSubtitle(subtitle)}
        {content}
      </div>
    );
  };

  const renderGamesExpandable = (section, items, options = {}) => {
    const sectionTitle = getSectionLabel(section, lang);
    const showAddCard = isAdmin && onAddGame && !options.hideAdd;

    if (items.length === 0 && !showAddCard && !loading) return null;

    return (
      <HomeExpandableGrid
        sectionKey={`${section.id}-${items.length}`}
        items={items}
        sectionTitle={sectionTitle}
        disablePeek={!!options.showAll}
        gridClassName={options.gridClassName || HOME_GRID_DENSE}
        layoutId={options.layoutId || 'dense'}
        loading={loading}
        loadingSkeleton={options.loadingSkeleton || denseGridSkeleton()}
        t={t}
        footerSlot={showAddCard ? (
          <AdminAddCard
            variant="game"
            ariaLabel={t.goToAddGames || t.adminGamesFromG2bulkOnly || t.addGame}
            onClick={() => onAddGame(options.addContext || {})}
          />
        ) : null}
        renderItem={(game, { isTeaser, index }) => (
          <HomeGameCard
            game={game}
            priority={!isTeaser && index != null && index < 4}
            enterIndex={isTeaser ? null : index}
            lang={lang}
            t={t}
            description={game.marketingDescription}
            packCount={game.packCount}
            offerCount={game.offerCount}
            teaser={isTeaser}
            onSelectGame={isTeaser ? undefined : onSelectGame}
            onEditGame={isTeaser ? undefined : onEditGame}
            isAdmin={isAdmin && !isTeaser}
            className="w-full min-w-0 h-full"
          />
        )}
      />
    );
  };

  const renderOffersExpandable = (section, items, {
    isSale = false,
    /** Navigate on Show more (suggested) instead of expanding in place */
    showMorePath = null,
  } = {}) => {
    const sectionTitle = getSectionLabel(section, lang);
    const visibleItems = items.filter((offer) => {
      if (!offerBelongsToStorefront(offer, games, storefrontGameIds)) return false;
      return !!getDisplayGameForOffer(offer, games, gamesById);
    });
    const showAddCard = isAdmin && onAddOffer;

    if (visibleItems.length === 0 && !showAddCard && !loading) return null;

    return (
      <HomeExpandableGrid
        sectionKey={`${section.id}-${visibleItems.length}-${showMorePath || 'expand'}`}
        items={visibleItems}
        sectionTitle={sectionTitle}
        gridClassName={HOME_GRID_DENSE}
        layoutId="dense"
        loading={loading}
        loadingSkeleton={denseGridSkeleton()}
        t={t}
        disablePeek={!!showMorePath}
        alwaysShowMore={!!showMorePath}
        onMoreClick={showMorePath ? () => navigate(showMorePath) : null}
        footerSlot={showAddCard ? (
          <AdminAddCard
            variant="offer"
            className="w-full min-w-0"
            ariaLabel={isSale ? t.addSaleOffer : t.addOffer}
            onClick={() => onAddOffer({ isSale })}
          />
        ) : null}
        renderItem={(offer, { isTeaser }) => {
          const game = getDisplayGameForOffer(offer, games, gamesById);
          return (
            <SaleOfferCard
              offer={offer}
              game={game}
              t={t}
              lang={lang}
              onSelectOffer={isTeaser ? undefined : onSelectOffer}
              onBuyNow={isTeaser ? undefined : onBuyNow}
              onAddToCart={isTeaser || isAdmin ? undefined : addToCart}
              onEditOffer={isTeaser ? undefined : onEditOffer}
              isAdmin={isAdmin && !isTeaser}
              unaffordable={unaffordable.has(String(offer.id))}
              className={`w-full min-w-0${isTeaser ? ' storefront-card--teaser pointer-events-none' : ''}`}
            />
          );
        }}
      />
    );
  };

  const renderSection = (section) => {
    if (!section.enabled) return null;

    switch (section.type) {
      case 'carousel': {
        if (loading) {
          return (
            <div className="carousel-skeleton animate-pulse w-full rounded-2xl bg-[var(--bg-surface)]" />
          );
        }
        if (carouselGames.length === 0 && !(isAdmin && onPickCarouselGame)) return null;
        return (
          <>
            <ProductCarousel
              key={section.id}
              products={carouselItems}
              t={t}
              lang={lang}
              isAdmin={isAdmin}
              onManageCarousel={onManageCarousel}
              onPickCarouselGame={onPickCarouselGame}
              onEditGame={(item) => {
                const game = games.find((g) => g.id === item.id);
                if (game) onEditGame?.(game);
              }}
              onMoveCarouselGame={onMoveCarouselGame}
              onSelectProduct={(item) => {
                if (item.isEvent) {
                  navigate('/events');
                  return;
                }
                if (onSelectGame) onSelectGame(games.find((g) => g.id === item.id));
              }}
            />
            <TrustStrip t={t} />
            <RecentPurchasesTicker t={t} lang={lang} />
            {!isAdmin && (
              <BuyAgainStrip user={user} offers={offers} games={games} t={t} lang={lang} onBuyNow={onBuyNow} />
            )}
          </>
        );
      }

      case 'sale_offers': {
        const saleItems = saleOffersMap.get(section.id) || [];
        return renderSectionBlock(
          section,
          'sale',
          null,
          renderOffersExpandable(section, saleItems, { isSale: true }),
        );
      }

      case 'offer_picks': {
        const picked = (section.offer_ids || [])
          .map((id) => offersWithGames.find((offer) => offer.id === id))
          .filter(Boolean);
        return renderSectionBlock(
          section,
          'sale',
          null,
          renderOffersExpandable(section, picked, { isSale: false }),
        );
      }

      case 'suggested_offers': {
        // Home: always 10 cards; Show more → /suggested (50 most bought)
        const pickedItems = (suggestedOffersMap.get(section.id) || []).slice(0, 10);
        return renderSectionBlock(
          section,
          'sale',
          null,
          renderOffersExpandable(section, pickedItems, {
            isSale: false,
            showMorePath: '/suggested',
          }),
        );
      }

      case 'customer_reviews': {
        return (
          <CustomerReviewsSection
            key={section.id}
            section={section}
            reviews={reviews}
            lang={lang}
            t={t}
            user={user}
            onReviewSubmitted={onReviewSubmitted}
          />
        );
      }

      case 'games': {
        const gamesSection = {
          ...section,
          title_en: section.title_en || t.g2bulkTopupsNav || t.chooseGame,
          title_ar: section.title_ar || t.g2bulkTopupsNav || t.chooseGame,
        };
        if (hasLaneTabs) {
          const giftSection = layout.find((s) => s.type === 'gift_cards') || {};
          const lanes = [
            { id: 'games', label: t.homeLaneGames, count: topupGamesWithStats.length, Icon: Gamepad2 },
            { id: 'vouchers', label: t.homeLaneVouchers, count: voucherGames.length, Icon: Ticket },
          ];
          const showVouchers = homeLane === 'vouchers';
          const laneContent = showVouchers
            ? renderGamesExpandable({ ...giftSection, id: giftSection.id || 'gift_cards' }, voucherGames, { layoutId: 'dense' })
            : renderGamesExpandable(gamesSection, topupGamesWithStats);
          return (
            <div className="home-section games-section home-games-section">
              <div className="home-lane-tabs" role="tablist" aria-label={t.homeLaneTabsLabel}>
                {lanes.map((lane) => {
                  const active = homeLane === lane.id;
                  return (
                    <button
                      key={lane.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      className={`home-lane-tab${active ? ' home-lane-tab--active' : ''}`}
                      onClick={() => setHomeLane(lane.id)}
                    >
                      <lane.Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>{lane.label}</span>
                      {!loading && <span className="home-lane-tab__count">{lane.count}</span>}
                    </button>
                  );
                })}
              </div>
              {renderSectionSubtitle(showVouchers ? t.g2bulkVouchersDesc : t.g2bulkTopupsDesc)}
              <div role="tabpanel" key={homeLane} className="animate-fade-in">
                {laneContent}
              </div>
            </div>
          );
        }
        const gamesContent = renderGamesExpandable(gamesSection, topupGamesWithStats);
        if (!gamesContent) return null;
        return renderSectionBlock(
          gamesSection,
          'games',
          t.g2bulkTopupsDesc,
          gamesContent,
        );
      }

      case 'gift_cards': {
        if (hasLaneTabs) return null; // shown as the "Vouchers" tab of the games section
        const giftSection = {
          ...section,
          title_en: section.title_en || t.g2bulkVouchersNav || t.giftCards,
          title_ar: section.title_ar || t.g2bulkVouchersNav || t.giftCards,
        };
        return renderSectionBlock(
          giftSection,
          'games',
          t.g2bulkVouchersDesc,
          renderGamesExpandable(giftSection, voucherGames, {
            gridClassName: HOME_GRID_VOUCHER,
            layoutId: 'voucher',
            loadingSkeleton: voucherGridSkeleton(),
          }),
        );
      }

      case 'gaming_accounts':
        return null;

      case 'game_picks': {
        const picked = (section.game_ids || [])
          .map((id) => gamesById.get(id))
          .filter(Boolean)
          .map((game) => {
            const activeOffers = offersByGameId.get(game.id) || [];
            return {
              ...game,
              packCount: activeOffers.length,
              marketingDescription: getGameMarketingDescription(game, lang, [game], activeOffers, t),
            };
          });
        if (picked.length === 0 && !loading && !(isAdmin && onAddGame)) return null;
        return renderSectionBlock(
          section,
          'sale',
          null,
          renderGamesExpandable(section, picked, { hideAdd: true }),
        );
      }

      case 'redeem_picks': {
        const picked = (section.game_ids || [])
          .map((id) => gamesById.get(id))
          .filter((game) => game && game.redemption_method === 'redeem_code')
          .map((game) => ({
            ...game,
            offerCount: (offersByGameId.get(game.id) || []).length,
          }));
        if (picked.length === 0 && !loading) return null;
        return renderSectionBlock(
          section,
          'games',
          null,
          renderGamesExpandable(section, picked, {
            hideAdd: true,
            gridClassName: HOME_GRID_VOUCHER,
            layoutId: 'voucher',
            loadingSkeleton: voucherGridSkeleton(),
          }),
        );
      }

      case 'social_links':
        return (
          <SocialLinksHomeSection
            key={section.id}
            section={section}
            lang={lang}
            t={t}
          />
        );

      default:
        return null;
    }
  };

  // Store-product sections go right after the games section (or at the end without one).
  const storeAnchorId = layout.find((section) => section.type === 'games' && section.enabled)?.id || null;
  const storeBlocks = storeSections.map(({ section, items }) => {
    const content = renderSectionBlock(
      section,
      'games',
      section.subtitle,
      renderGamesExpandable(section, items, { hideAdd: true }),
    );
    return content ? <div key={section.id}>{content}</div> : null;
  });

  const contactFab = (
    <HomeContactFab t={t} lang={lang} stacked={isAdminUser} />
  );

  const previewFab = isAdminUser && typeof document !== 'undefined'
    ? createPortal(
      <button
        type="button"
        className={`home-preview-fab ${homePreviewAsUser ? 'home-preview-fab--active' : ''}`}
        onClick={() => onToggleHomePreview?.(!homePreviewAsUser)}
        title={homePreviewAsUser ? t.homePreviewExit : t.homePreviewAsUser}
        aria-label={homePreviewAsUser ? t.homePreviewExit : t.homePreviewAsUser}
        aria-pressed={homePreviewAsUser}
      >
        {homePreviewAsUser
          ? <EyeOff className="w-5 h-5" strokeWidth={2} />
          : <Eye className="w-5 h-5" strokeWidth={2} />}
      </button>,
      document.body,
    )
    : null;

  return (
    <div className="space-y-10 sm:space-y-14 md:space-y-16 animate-fade-in">
      <h1 className="sr-only">{t.homeHeading}</h1>
      {contactFab}
      {previewFab}
      {storeEvent && <EventDecor event={storeEvent} />}
      {storeEvent && eventOptions.banner !== false && (
        <EventBanner
          event={storeEvent}
          t={t}
          lang={lang}
          compact={!isAdmin && eventOptions.carouselSlide !== false}
        />
      )}
      {layout.map((section) => {
        const content = renderSection(section);
        const withStore = section.id === storeAnchorId;
        if (!content && !withStore) return null;
        return (
          <div key={section.id} className={withStore ? 'space-y-10 sm:space-y-14 md:space-y-16' : undefined}>
            {content}
            {withStore && storeBlocks}
          </div>
        );
      })}
      {!storeAnchorId && storeBlocks}
    </div>
  );
}