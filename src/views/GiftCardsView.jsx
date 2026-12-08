import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import HomeGameCard from '../components/ui/HomeGameCard';
import CatalogCategoryHeader from '../components/catalog/CatalogCategoryHeader';
import CatalogPageShell from '../components/catalog/CatalogPageShell';
import CatalogSearchBar from '../components/catalog/CatalogSearchBar';
import CatalogGrid from '../components/catalog/CatalogGrid';
import {
  filterVoucherGamesBySegment,
  getCatalogVoucherGames,
} from '../lib/catalogUtils';
import { filterGamesByQuery } from '../lib/searchUtils';
import { formatMessage } from '../lib/i18n';
import {
  CATALOG_NAV_ITEMS,
  getCatalogNavDesc,
  getCatalogNavLabel,
  VOUCHER_FILTER_ALL,
  VOUCHER_FILTER_GAME,
  VOUCHER_FILTER_PLATFORM,
} from '../lib/catalogNav';

const NAV_ITEM = CATALOG_NAV_ITEMS[1];
const PAGE_CHUNK = 36;

const FILTER_OPTIONS = [
  { id: VOUCHER_FILTER_ALL, labelKey: 'voucherFilterAll' },
  { id: VOUCHER_FILTER_PLATFORM, labelKey: 'voucherFilterPlatform' },
  { id: VOUCHER_FILTER_GAME, labelKey: 'voucherFilterGame' },
];

export default function GiftCardsView({
  games = [],
  offers = [],
  t = {},
  lang = 'en',
  onSelectGame,
  onEditGame,
  isAdmin = false,
  loading = false,
}) {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [query, setQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_CHUNK);

  const initialFilter = searchParams.get('filter') === VOUCHER_FILTER_PLATFORM
    ? VOUCHER_FILTER_PLATFORM
    : searchParams.get('filter') === VOUCHER_FILTER_GAME
      ? VOUCHER_FILTER_GAME
      : VOUCHER_FILTER_ALL;

  const [segmentFilter, setSegmentFilter] = useState(initialFilter);

  useEffect(() => {
    setVisibleLimit(PAGE_CHUNK);
  }, [query, segmentFilter]);

  const categoryLabel = getCatalogNavLabel(t, lang, NAV_ITEM);

  const offerCountByGame = useMemo(() => {
    const map = new Map();
    for (const offer of offers) {
      if (offer && offer.active !== false && offer.game_id) {
        map.set(offer.game_id, (map.get(offer.game_id) || 0) + 1);
      }
    }
    return map;
  }, [offers]);

  const voucherGames = useMemo(() => {
    const base = getCatalogVoucherGames(games)
      .map((game) => ({
        ...game,
        offerCount: offerCountByGame.get(game.id) || 0,
      }))
      .filter((game) => game.offerCount > 0 || game.catalog_source === 'live' || isAdmin);

    const segmented = filterVoucherGamesBySegment(base, segmentFilter);
    return filterGamesByQuery(segmented, query);
  }, [games, offerCountByGame, isAdmin, segmentFilter, query]);

  const visibleGames = useMemo(
    () => voucherGames.slice(0, visibleLimit),
    [voucherGames, visibleLimit],
  );
  const remaining = Math.max(0, voucherGames.length - visibleGames.length);

  return (
    <CatalogPageShell
      wide
      lang={lang}
      backLabel={t.backToHome}
      onBack={() => navigate('/')}
      breadcrumb={[{ label: categoryLabel }]}
    >
      <CatalogCategoryHeader
        title={categoryLabel}
        subtitle={getCatalogNavDesc(t, lang, NAV_ITEM) || t.giftCardsDesc}
      />

      <CatalogSearchBar
        value={query}
        onChange={setQuery}
        placeholder={t.searchGiftCards}
      />

      <div className="flex flex-wrap gap-2 mb-6">
        {FILTER_OPTIONS.map((option) => {
          const active = segmentFilter === option.id;
          return (
            <button
              key={option.id}
              type="button"
              onClick={() => setSegmentFilter(option.id)}
              className={`px-4 py-2 rounded-full text-sm font-semibold border transition-colors ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent)]/10 text-[var(--accent)]'
                  : 'border-[var(--border)] text-[var(--text-sec)] hover:border-[var(--accent)]/50'
              }`}
            >
              {t[option.labelKey]}
            </button>
          );
        })}
      </div>

      <CatalogGrid loading={loading} count={voucherGames.length} emptyTitle={t.noGiftCards}>
        {visibleGames.map((game) => (
          <HomeGameCard
            key={game.id}
            game={game}
            lang={lang}
            t={t}
            offerCount={game.offerCount}
            onSelectGame={onSelectGame}
            onEditGame={onEditGame}
            isAdmin={isAdmin}
          />
        ))}
      </CatalogGrid>

      {remaining > 0 && (
        <div className="mt-8 flex justify-center">
          <button
            type="button"
            onClick={() => setVisibleLimit((prev) => prev + PAGE_CHUNK)}
            className="btn btn-secondary px-6 py-2.5 text-sm"
          >
            {formatMessage(t.showMoreSection, { title: categoryLabel, count: remaining }) || t.showMorePlain}
          </button>
        </div>
      )}
    </CatalogPageShell>
  );
}