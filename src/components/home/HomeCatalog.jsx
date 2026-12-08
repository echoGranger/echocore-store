import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { ChevronLeft, Heart, X } from 'lucide-react';
import CatalogSearchBar from '../catalog/CatalogSearchBar';
import AdminAddCard from '../admin/AdminAddCard';
import AdminEditButton from '../admin/AdminEditButton';
import FavoriteButton from '../ui/FavoriteButton';
import ProductArt from '../ui/ProductArt';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { getGameCardImageUrl } from '../../lib/gameImages';
import { presetImageUrl } from '../../lib/imageUtils';
import { formatPrice } from '../../lib/offerDisplay';
import { formatCountNoun, formatMessage } from '../../lib/i18n';
import {
  buildCatalogFamilies,
  familyDisplayName,
  familyHaystack,
  matchesQuery,
  sortFamilies,
} from '../../lib/catalogFamilies';

/**
 * Every product on the home page, without the weight: one tile per product
 * family (regions open in a sheet), small mirrored images, and tiles built in
 * steps of STEP as the customer scrolls. Favourites come first.
 */
const STEP = 24;
const LANES = ['all', 'topup', 'voucher'];
const SORTS = ['featured', 'name', 'price'];

function Price({ value, t }) {
  if (value == null) return null;
  const [before, after = ''] = String(t.catalogFrom || '{price}').split('{price}');
  return (
    <span className="home-catalog__from">
      {before}
      <bdi dir="ltr">${formatPrice(value)}</bdi>
      {after}
    </span>
  );
}

function TileImage({ game, name, eager, variant = 'tile' }) {
  const src = getGameCardImageUrl(game);
  return (
    <ProductArt
      src={src ? presetImageUrl(src, 'cardCover') : null}
      name={name}
      variant={variant}
      imgClassName="home-catalog__img"
      width="240"
      height="180"
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
    />
  );
}

function CatalogTile({ family, lang, t, eager, favorite, isAdmin, onOpen, onEditGame }) {
  const name = familyDisplayName(family, lang);
  const single = family.members.length === 1;
  const game = family.cover;
  const meta = family.regionCount > 1
    ? formatCountNoun(t, lang, family.regionCount, 'catalogRegionCount')
    : formatCountNoun(t, lang, family.packs, 'packCount');
  const body = (
    <>
      <span className="home-catalog__media">
        <TileImage game={game} name={name} eager={eager} />
        {favorite && (
          <span className="home-catalog__fav" title={t.favoriteBadge} aria-label={t.favoriteBadge}>
            <Heart className="w-3.5 h-3.5" fill="currentColor" aria-hidden="true" />
          </span>
        )}
      </span>
      <span className="home-catalog__name"><bdi>{name}</bdi></span>
      <span className="home-catalog__meta">
        <Price value={family.from} t={t} />
        <span className="home-catalog__count">{meta}</span>
      </span>
    </>
  );

  const handleClick = (event) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return; // new tab via the real link
    event.preventDefault();
    onOpen(family, event.currentTarget);
  };

  return (
    <li className="home-catalog__tile">
      {single ? (
        <Link to={`/game/${game.slug || game.id}`} className="home-catalog__card" onClick={handleClick}>
          {body}
        </Link>
      ) : (
        <button type="button" className="home-catalog__card" onClick={handleClick} aria-haspopup="dialog">
          {body}
        </button>
      )}
      {isAdmin && single && onEditGame && (
        <AdminEditButton
          iconOnly
          label={t.edit}
          onClick={() => onEditGame(game)}
          className="home-catalog__edit bg-black/55 backdrop-blur-sm"
        />
      )}
    </li>
  );
}

function RegionSheet({ family, lang, t, favorites, onNotify, isAdmin, onPick, onEditGame, onClose }) {
  const closeRef = useRef(null);
  useBodyScrollLock(true);
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (event) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const name = familyDisplayName(family, lang);
  // Names seen per region: when two products share a region, their names (if they
  // differ) tell them apart; admins also get the slug.
  const regionNames = family.members.reduce(
    (map, m) => map.set(m.region, (map.get(m.region) || new Set()).add(m.game.name_en)),
    new Map(),
  );
  const regionCounts = family.members.reduce((map, m) => map.set(m.region, (map.get(m.region) || 0) + 1), new Map());

  return createPortal(
    // Portalled to <body>, outside the app's dir="rtl" wrapper: set it again.
    <div className="home-catalog-sheet" role="presentation" dir={lang === 'ar' ? 'rtl' : 'ltr'} onClick={onClose}>
      <div
        className="home-catalog-sheet__panel"
        role="dialog"
        aria-modal="true"
        aria-label={name}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="home-catalog-sheet__head">
          <div className="min-w-0">
            <h3 className="home-catalog-sheet__title"><bdi>{name}</bdi></h3>
            <p className="home-catalog-sheet__sub">
              {formatCountNoun(t, lang, family.regionCount, 'catalogRegionCount')}
              {' · '}
              {formatCountNoun(t, lang, family.packs, 'packCount')}
              {' · '}
              {t.catalogPickRegion}
            </p>
          </div>
          <button ref={closeRef} type="button" className="home-catalog-sheet__close" onClick={onClose} aria-label={t.catalogSheetClose}>
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>
        <ul className="home-catalog-sheet__list">
          {family.members.map(({ game, region, packs, from }) => {
            const regionLabel = t.regionNames?.[region] || region;
            const repeated = regionCounts.get(region) > 1;
            const showName = repeated && regionNames.get(region).size > 1;
            const showSlug = repeated && isAdmin;
            return (
              <li key={game.id} className="home-catalog-sheet__row">
                <Link
                  to={`/game/${game.slug || game.id}`}
                  className="home-catalog-sheet__pick"
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    onPick(game);
                  }}
                >
                  <span className="home-catalog-sheet__thumb"><TileImage game={game} name={name} eager variant="thumb" /></span>
                  <span className="min-w-0 flex-1">
                    <span className="home-catalog-sheet__region">
                      <bdi>{regionLabel}</bdi>
                      {(showName || showSlug) && (
                        <span className="home-catalog-sheet__variant">
                          {showName && <> · <bdi>{game.name_en}</bdi></>}
                          {showSlug && <> <bdi dir="ltr">{game.slug}</bdi></>}
                        </span>
                      )}
                    </span>
                    <span className="home-catalog-sheet__packs">{formatCountNoun(t, lang, packs, 'packCount')}</span>
                  </span>
                  <Price value={from} t={t} />
                  <ChevronLeft className="home-catalog-sheet__chev" aria-hidden="true" />
                </Link>
                <FavoriteButton gameId={game.id} favorites={favorites} t={t} onNotify={onNotify} size="sm" />
                {isAdmin && onEditGame && (
                  <AdminEditButton iconOnly label={t.edit} onClick={() => onEditGame(game)} />
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>,
    document.body,
  );
}

export default function HomeCatalog({
  topupGames = [],
  voucherGames = [],
  offersByGameId,
  lang,
  t = {},
  loading = false,
  isAdmin = false,
  favorites,
  onNotify,
  onSelectGame,
  onEditGame,
  onAddGame,
  groupRegions = true,
  defaultSort = 'featured',
}) {
  const [query, setQuery] = useState('');
  const [lane, setLane] = useState('all');
  const [sort, setSort] = useState(defaultSort);
  // The admin changed the default in the dashboard: follow it.
  useEffect(() => { setSort(defaultSort); }, [defaultSort]);
  const [shown, setShown] = useState(STEP);
  const [sheet, setSheet] = useState(null);
  const sentinelRef = useRef(null);
  const returnFocusRef = useRef(null);

  const families = useMemo(() => buildCatalogFamilies([
    ...topupGames.map((game) => ({ game, kind: 'topup' })),
    ...voucherGames.map((game) => ({ game, kind: 'voucher' })),
  ], offersByGameId, { groupRegions }), [topupGames, voucherGames, offersByGameId, groupRegions]);

  const regionName = useCallback((region) => t.regionNames?.[region] || region, [t.regionNames]);
  const haystacks = useMemo(
    () => new Map(families.map((family) => [family.key, familyHaystack(family, regionName)])),
    [families, regionName],
  );

  const favoriteIds = favorites?.favoriteIds;
  const isFavoriteFamily = useCallback(
    (family) => !!favoriteIds?.size && family.ids.some((id) => favoriteIds.has(id)),
    [favoriteIds],
  );

  const searched = useMemo(() => {
    const term = query.trim();
    return term ? families.filter((family) => matchesQuery(haystacks.get(family.key), term)) : families;
  }, [families, haystacks, query]);

  const laneCounts = useMemo(() => ({
    all: searched.length,
    topup: searched.filter((family) => family.kind === 'topup').length,
    voucher: searched.filter((family) => family.kind === 'voucher').length,
  }), [searched]);
  const hasBothLanes = topupGames.length > 0 && voucherGames.length > 0;
  const activeLane = hasBothLanes ? lane : 'all';

  const visibleFamilies = useMemo(() => sortFamilies(
    activeLane === 'all' ? searched : searched.filter((family) => family.kind === activeLane),
    sort,
    { lang, isFavorite: isFavoriteFamily },
  ), [searched, activeLane, sort, lang, isFavoriteFamily]);

  const regionTotal = useMemo(
    () => visibleFamilies.reduce((sum, family) => sum + family.members.length, 0),
    [visibleFamilies],
  );

  // New filter → start again from the first step.
  useEffect(() => { setShown(STEP); }, [query, activeLane, sort]);

  // Build more tiles as the end of the grid comes near; re-runs after each
  // step, so it keeps filling while the end is still in view.
  const hasMore = shown < visibleFamilies.length;
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasMore || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setShown((n) => n + STEP);
    }, { rootMargin: '900px 0px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, shown]);

  const openFamily = useCallback((family, trigger) => {
    if (family.members.length === 1) {
      onSelectGame?.(family.cover);
      return;
    }
    returnFocusRef.current = trigger || null;
    setSheet(family);
  }, [onSelectGame]);

  const closeSheet = useCallback(() => {
    setSheet(null);
    returnFocusRef.current?.focus?.();
  }, []);

  if (loading) {
    return (
      <ul className="home-catalog__grid" aria-hidden="true">
        {Array.from({ length: 12 }, (_, i) => (
          <li key={i} className="home-catalog__tile">
            <span className="home-catalog__card home-catalog__card--skeleton">
              <span className="home-catalog__media sk-block" />
              <span className="sk-block home-catalog__sk-line" />
              <span className="sk-block home-catalog__sk-line home-catalog__sk-line--short" />
            </span>
          </li>
        ))}
      </ul>
    );
  }

  const term = query.trim();

  return (
    <div className="home-catalog">
      <div className="home-catalog__controls">
        <CatalogSearchBar
          value={query}
          onChange={setQuery}
          placeholder={t.catalogSearchPlaceholder}
          className="home-catalog__search !mb-0"
        />
        <div className="home-catalog__filters">
          {hasBothLanes && (
            <div className="inbox-filter-bar home-catalog__lanes" role="tablist" aria-label={t.homeLaneTabsLabel}>
              {LANES.map((id) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={activeLane === id}
                  className={`inbox-filter-chip${activeLane === id ? ' inbox-filter-chip--active' : ''}`}
                  onClick={() => setLane(id)}
                >
                  {id === 'all' ? t.catalogLaneAll : id === 'topup' ? t.homeLaneGames : t.homeLaneVouchers}
                  <span className="inbox-filter-chip-count">{laneCounts[id]}</span>
                </button>
              ))}
            </div>
          )}
          <label className="home-catalog__sort">
            <span className="sr-only">{t.catalogSortLabel}</span>
            <select value={sort} onChange={(event) => setSort(event.target.value)} className="input home-catalog__select">
              {SORTS.map((id) => (
                <option key={id} value={id}>
                  {id === 'featured' ? t.catalogSortFeatured : id === 'name' ? t.catalogSortName : t.catalogSortPrice}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <p className="home-catalog__summary" aria-live="polite">
        {formatMessage(t.catalogSummary, { products: visibleFamilies.length, regions: regionTotal })}
      </p>

      {visibleFamilies.length === 0 && !(isAdmin && onAddGame) ? (
        <div className="home-catalog__empty">
          <p>{formatMessage(t.catalogNoResults, { query: term })}</p>
          {term && (
            <button type="button" className="btn btn-secondary text-sm px-4 py-2" onClick={() => setQuery('')}>
              {t.clearSearch}
            </button>
          )}
        </div>
      ) : (
        <ul className="home-catalog__grid">
          {visibleFamilies.slice(0, shown).map((family, index) => (
            <CatalogTile
              key={family.key}
              family={family}
              lang={lang}
              t={t}
              eager={index < 6}
              favorite={isFavoriteFamily(family)}
              isAdmin={isAdmin}
              onOpen={openFamily}
              onEditGame={onEditGame}
            />
          ))}
          {isAdmin && onAddGame && !hasMore && (
            <li className="home-catalog__tile">
              <AdminAddCard
                variant="game"
                className="home-catalog__add"
                ariaLabel={t.goToAddGames || t.addGame}
                onClick={() => onAddGame({})}
              />
            </li>
          )}
        </ul>
      )}
      {hasMore && <div ref={sentinelRef} className="home-catalog__sentinel" aria-hidden="true" />}

      {sheet && (
        <RegionSheet
          family={sheet}
          lang={lang}
          t={t}
          favorites={favorites}
          onNotify={onNotify}
          isAdmin={isAdmin}
          onEditGame={onEditGame}
          onClose={closeSheet}
          onPick={(game) => {
            setSheet(null);
            onSelectGame?.(game);
          }}
        />
      )}
    </div>
  );
}
