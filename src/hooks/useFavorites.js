'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import eventBus from '@/class/EventBus';
import favoritesService from '@/services/FavoritesService';

/**
 * Favorites list + toggle, backed by FavoritesService. Multiple components may
 * mount this hook at once (EiBi tab, Spots tab); the service's single-flight
 * init and the shared `favorites:changed` event keep them in sync.
 */
export default function useFavorites() {
  const [favorites, setFavorites] = useState(() => favoritesService.getAll());

  useEffect(() => {
    const onChanged = list => setFavorites(list);
    eventBus.on('favorites:changed', onChanged);
    favoritesService.init().catch(() => {
      // IndexedDB unavailable — favorites stay in-memory-only for this session.
    });
    return () => eventBus.off('favorites:changed', onChanged);
  }, []);

  const keys = useMemo(() => new Set(favorites.map(f => f.key)), [favorites]);

  const toggle = useCallback(favorite => {
    favoritesService.toggle(favorite).catch(() => { /* degraded to session-only */ });
  }, []);

  // Stable identity unless contents change — consumers pass pieces of this to
  // memoized children.
  return useMemo(() => ({ favorites, keys, toggle }), [favorites, keys, toggle]);
}
