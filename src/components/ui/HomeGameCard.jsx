import { useCallback, useState } from 'react';
import { Link } from 'react-router-dom';
import { Ticket, Gamepad2, Globe2 } from 'lucide-react';
import AdminEditButton from '../admin/AdminEditButton';
import { getGameCardImageUrl, presetGameCardImage } from '../../lib/gameImages';
import { isVoucherGame } from '../../lib/catalogUtils';
import { brandUserText } from '../../lib/branding';
import { formatCountNoun } from '../../lib/i18n';
import { getGameCurrency } from '../../lib/gameCurrency';

export default function HomeGameCard({
  game,
  lang,
  t = {},
  description = '',
  variant,
  offerCount,
  packCount,
  teaser = false,
  onSelectGame,
  onEditGame,
  isAdmin = false,
  className = '',
  priority = false,
  enterIndex = null,
}) {
  const [imgLoaded, setImgLoaded] = useState(false);
  // Images served from the HTTP cache can finish before React attaches onLoad.
  const imgRef = useCallback((node) => {
    if (node && node.complete && node.naturalWidth > 0) setImgLoaded(true);
  }, []);
  const isAr = lang === 'ar';
  const isVoucher = variant === 'voucher'
    || variant === 'account'
    || isVoucherGame(game);
  const regionCount = Number(game.variant_count || game.region_count || 0);
  const hasRegions = !isVoucher && regionCount > 1;
  const packs = packCount ?? offerCount;
  if (!game) return null;

  const gameName = brandUserText(isAr ? game.name_ar : game.name_en);
  const cardImageUrl = getGameCardImageUrl(game);
  const cardBadge = (isAr ? game.card_badge_ar : game.card_badge_en) || game.card_badge_en || game.card_badge_ar || null;
  const currency = isVoucher ? null : getGameCurrency(game);
  const region = !isVoucher && game.region_label && game.region_label !== 'Global'
    ? (t.regionNames?.[game.region_label] || game.region_label)
    : null;

  const metaLabel = isVoucher
    ? (packs != null
      ? formatCountNoun(t, lang, packs, 'packCount')
      : null)
    : hasRegions
      ? `${regionCount} ${t.regionsBadge || (isAr ? 'مناطق' : 'regions')}`
      : (packs != null
        ? formatCountNoun(t, lang, packs, 'packCount')
        : `${currency || t.topUp || 'Top-up'}`);

  const gamePath = `/game/${game.slug || game.id}`;
  const CardElement = teaser ? 'div' : Link;

  const handleOpen = (event) => {
    // Let the browser handle new-tab / modified clicks via the real link
    if (event && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)) return;
    if (!teaser && onSelectGame) {
      event?.preventDefault();
      onSelectGame(game);
    }
  };

  return (
      <CardElement
        {...(teaser ? {} : { to: gamePath })}
        onClick={teaser ? undefined : handleOpen}
        style={enterIndex != null ? { '--enter-i': Math.min(enterIndex, 11) } : undefined}
        className={`storefront-card home-game-card${enterIndex != null ? ' card-enter' : ''}${isVoucher ? ' home-game-card--ticket' : ''} group flex flex-col transition-all duration-300 ${
          teaser
            ? 'storefront-card--teaser home-game-card--teaser pointer-events-none select-none'
            : 'cursor-pointer active:scale-[0.99]'
        } ${className}`.trim()}
        aria-hidden={teaser || undefined}
        tabIndex={teaser ? -1 : undefined}
      >
        <div className="relative aspect-[16/10] sm:aspect-[4/3] overflow-hidden bg-[var(--bg-elevated)] flex-shrink-0">
          {cardImageUrl ? (
            <img
              src={presetGameCardImage(cardImageUrl)}
              alt={gameName}
              ref={imgRef}
              loading={priority ? 'eager' : 'lazy'}
              fetchPriority={priority ? 'high' : undefined}
              decoding="async"
              onLoad={() => setImgLoaded(true)}
              className={`home-card-img absolute inset-0 w-full h-full object-cover${imgLoaded ? ' is-loaded' : ''}`}
            />
          ) : (
            <div className="absolute inset-0 bg-[var(--bg-elevated)]" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-black/10 to-transparent" />

          {!teaser && region && (
            <div className="home-game-card-cue">
              <span className="home-game-card-cue__chip home-game-card-cue__chip--region" title={t.cardRegionLabel}>
                <Globe2 className="w-3 h-3" aria-hidden="true" />
                <bdi>{region}</bdi>
              </span>
            </div>
          )}

          <div className="absolute top-2 left-2 right-2 flex items-start justify-between gap-1.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              {!teaser && cardBadge && (
                <span className="card-grid-badge px-2 py-1 text-[11px] font-bold rounded-md shadow-sm inline-flex items-center gap-1">
                  {cardBadge}
                </span>
              )}
              {isVoucher && (
                <span
                  className="home-game-card-badge home-game-card-badge--icon home-game-card-badge--voucher"
                  aria-label={t.giftCards || (isAr ? 'بطاقات وقسائم' : 'Gift cards & vouchers')}
                >
                  <Ticket className="w-3.5 h-3.5" aria-hidden="true" />
                </span>
              )}
              {!isVoucher && !region && (
                <span
                  className="home-game-card-badge home-game-card-badge--icon home-game-card-badge--game"
                  aria-label={t.game}
                >
                  <Gamepad2 className="w-3.5 h-3.5" aria-hidden="true" />
                </span>
              )}
            </div>
            {isAdmin && onEditGame && !teaser && (
              <AdminEditButton
                iconOnly
                label={t.edit || 'Edit'}
                onClick={() => onEditGame(game)}
                className="bg-black/50 backdrop-blur-sm"
              />
            )}
          </div>
        </div>

        <div className="storefront-card__body flex flex-col flex-1 p-2.5 sm:p-3 gap-1 min-w-0">
          <h3 dir="auto" className={`font-semibold text-sm sm:text-[15px] leading-snug text-[var(--text-primary)] truncate ${isAr ? 'text-right' : 'text-left'}`}>
            {gameName}
          </h3>
          {description && (
            <p className="text-[11px] sm:text-xs text-[var(--text-sec)] truncate leading-relaxed">
              {description}
            </p>
          )}
          {metaLabel && (
            <p className="text-[11px] sm:text-xs text-[var(--text-muted)] truncate mt-auto inline-flex items-center gap-1">
              {!isVoucher && <Gamepad2 className="w-3 h-3 flex-shrink-0" aria-hidden="true" />}
              {metaLabel}
            </p>
          )}
        </div>
      </CardElement>
  );
}