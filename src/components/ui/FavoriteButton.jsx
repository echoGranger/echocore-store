import { useState } from 'react';
import { Heart } from 'lucide-react';

/**
 * Heart toggle for one product. Saved per account (user_favorites);
 * guests are sent to sign in first. `favorites` comes from useFavorites(user).
 */
export default function FavoriteButton({
  gameId,
  favorites,
  t = {},
  onNotify,
  size = 'md',
  className = '',
}) {
  const [busy, setBusy] = useState(false);
  if (!gameId || !favorites) return null;
  const on = favorites.isFavorite(gameId);
  const label = !favorites.signedIn ? t.favoriteSignIn : on ? t.favoriteRemove : t.favoriteAdd;

  const handleClick = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      await favorites.toggle(gameId);
    } catch (err) {
      onNotify?.(err?.message === 'favorites_limit' || /favorites_limit/.test(err?.message || '')
        ? t.favoriteLimit
        : t.favoriteError, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`fav-btn fav-btn--${size}${on ? ' fav-btn--on' : ''} ${className}`.trim()}
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={handleClick}
    >
      <Heart className="fav-btn__icon" aria-hidden="true" fill={on ? 'currentColor' : 'none'} strokeWidth={2} />
    </button>
  );
}
