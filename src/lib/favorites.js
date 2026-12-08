import { supabase } from './supabase';

/**
 * Customer favourite products (table user_favorites, one row per account +
 * game). Kept in the database, not the browser, so favourites follow the
 * customer to every device. One shared store per page: every heart and list
 * re-renders from it.
 */

const EMPTY = new Set();
let state = { userId: null, ids: EMPTY, loaded: false };
let pendingUser = null;
const listeners = new Set();

function setState(next) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

export function subscribeFavorites(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getFavoritesState() {
  return state;
}

/** Loads the signed-in user's favourites once; clears them on sign-out. */
export async function loadFavorites(userId) {
  if (!userId) {
    pendingUser = null;
    if (state.userId || state.ids.size) setState({ userId: null, ids: EMPTY, loaded: false });
    return;
  }
  if ((state.userId === userId && state.loaded) || pendingUser === userId) return;
  pendingUser = userId;
  if (state.userId !== userId) setState({ userId, ids: EMPTY, loaded: false });
  const { data, error } = await supabase
    .from('user_favorites')
    .select('game_id')
    .eq('user_id', userId);
  if (pendingUser !== userId) return; // signed out or switched account meanwhile
  pendingUser = null;
  if (error) {
    console.warn('favorites:', error.message);
    return;
  }
  setState({ ids: new Set((data || []).map((row) => row.game_id)), loaded: true });
}

/**
 * Adds or removes one favourite. The heart flips at once and flips back if
 * the database refuses. Resolves to the new state, or throws the error.
 */
export async function toggleFavorite(gameId) {
  const { userId } = state;
  if (!userId || !gameId) throw new Error('not_signed_in');
  const wasFavorite = state.ids.has(gameId);
  const apply = (on) => {
    const ids = new Set(state.ids);
    if (on) ids.add(gameId);
    else ids.delete(gameId);
    setState({ ids });
  };
  apply(!wasFavorite);
  const { error } = wasFavorite
    ? await supabase.from('user_favorites').delete().eq('user_id', userId).eq('game_id', gameId)
    : await supabase.from('user_favorites').insert({ user_id: userId, game_id: gameId });
  if (error && !(error.code === '23505' && !wasFavorite)) { // already saved elsewhere = fine
    apply(wasFavorite);
    throw error;
  }
  return !wasFavorite;
}

/** Favourites first (in the order given), everything else after, original order kept. */
export function favoritesFirst(items, isFavorite) {
  const favs = [];
  const rest = [];
  for (const item of items) (isFavorite(item) ? favs : rest).push(item);
  return favs.length ? [...favs, ...rest] : items;
}
