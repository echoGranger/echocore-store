import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import HomeGameCard from '../components/ui/HomeGameCard';
import CatalogCategoryHeader from '../components/catalog/CatalogCategoryHeader';
import CatalogPageShell from '../components/catalog/CatalogPageShell';
import CatalogSearchBar from '../components/catalog/CatalogSearchBar';
import CatalogGrid from '../components/catalog/CatalogGrid';
import { getVisibleTopupGames } from '../lib/catalogUtils';
import { filterGamesByQuery } from '../lib/searchUtils';
import { formatMessage } from '../lib/i18n';
import {
  CATALOG_NAV_ITEMS,
  getCatalogNavDesc,
  getCatalogNavLabel,
} from '../lib/catalogNav';

const NAV_ITEM = CATALOG_NAV_ITEMS[0];
const PAGE_CHUNK = 36;

export default function AllGamesView({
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
  const [query, setQuery] = useState('');
  const [visibleLimit, setVisibleLimit] = useState(PAGE_CHUNK);
  const categoryLabel = getCatalogNavLabel(t, lang, NAV_ITEM);

  useEffect(() => {
    setVisibleLimit(PAGE_CHUNK);
  }, [query]);

  const offerCountByGame = useMemo(() => {
    const map = new Map();
    for (const offer of offers) {
      if (offer && offer.active !== false && offer.game_id) {
        map.set(offer.game_id, (map.get(offer.game_id) || 0) + 1);
      }
    }
    return map;
  }, [offers]);

  const storefrontGames = useMemo(() => {
    const base = getVisibleTopupGames(games, offers, { isAdmin })
      .map((game) => ({
        ...game,
        offerCount: offerCountByGame.get(game.id) || 0,
      }));
    return filterGamesByQuery(base, query);
  }, [games, offers, offerCountByGame, isAdmin, query]);

  const visibleGames = useMemo(
    () => storefrontGames.slice(0, visibleLimit),
    [storefrontGames, visibleLimit],
  );
  const remaining = Math.max(0, storefrontGames.length - visibleGames.length);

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
        subtitle={getCatalogNavDesc(t, lang, NAV_ITEM) || t.chooseGame}
      />

      <CatalogSearchBar
        value={query}
        onChange={setQuery}
        placeholder={t.searchTopupGames}
      />

      <CatalogGrid loading={loading} count={storefrontGames.length} emptyTitle={t.noGamesAvailable}>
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

      {!loading && storefrontGames.length > 0 && (
        <p className="text-sm text-[var(--text-muted)] text-center mt-8">
          {t.clickAnyGame}
        </p>
      )}
    </CatalogPageShell>
  );
}