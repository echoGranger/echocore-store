import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  getFavoritesState,
  loadFavorites,
  subscribeFavorites,
  toggleFavorite,
} from '../lib/favorites';

const NONE = new Set();

/**
 * The signed-in customer's favourite product ids (shared by every caller).
 * `toggle(gameId)` sends guests to sign in and brings them back afterwards.
 */
export function useFavorites(user) {
  const userId = user?.id || null;
  const navigate = useNavigate();
  const location = useLocation();
  const state = useSyncExternalStore(subscribeFavorites, getFavoritesState, getFavoritesState);

  useEffect(() => {
    loadFavorites(userId);
  }, [userId]);

  const ids = state.userId === userId ? state.ids : null;

  const toggle = useCallback(async (gameId) => {
    if (!userId) {
      navigate('/login', { state: { from: `${location.pathname}${location.search}` } });
      return null;
    }
    return toggleFavorite(gameId);
  }, [userId, navigate, location.pathname, location.search]);

  return {
    favoriteIds: ids || NONE,
    isFavorite: (gameId) => !!ids && ids.has(gameId),
    toggle,
    signedIn: !!userId,
  };
}
