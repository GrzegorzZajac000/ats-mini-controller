'use client';

import { useEffect, useMemo, useState } from 'react';
import eventBus from '@/class/EventBus';
import config from '@/const/config';
import { buildFavoriteMatcher, normalizeSpot } from '@/functions/favoritesMatch';
import latLonToGrid4 from '@/functions/latLonToGrid4';
import useFavorites from '@/hooks/useFavorites';
import useGeolocation from '@/hooks/useGeolocation';
import usePskLive from '@/hooks/usePskLive';
import useSpotsFeed from '@/hooks/useSpotsFeed';

export const SPOT_SOURCES = ['eibi', 'pota', 'dxc', 'psk'];

/**
 * The live spot sources behind the Stations list (POTA, DX cluster, PSK
 * Reporter over MQTT), shared by the current UI's SpotsTab and the
 * redesign's station list. Only the selected source polls or streams; the
 * others cost nothing. Observed batches are published as `spots:data` for
 * the favourite alerts. Moved here unchanged from SpotsTab.js.
 */
export default function useSpotSources() {
  const [source, setSource] = useState('eibi');
  const [pskRetry, setPskRetry] = useState(0);
  const [favOnly, setFavOnly] = useState(false);

  const { favorites, keys: favoriteKeys, toggle: toggleFavorite } = useFavorites();
  const favoriteMatcher = useMemo(() => buildFavoriteMatcher(favorites), [favorites]);

  // Only the active source polls/streams; the others generate zero traffic.
  const pota = useSpotsFeed('/api/pota', config.spots.potaRefreshMs, source === 'pota');
  const dxc = useSpotsFeed('/api/dxc', config.spots.dxcRefreshMs, source === 'dxc');

  const geo = useGeolocation();
  const grid4 = useMemo(
    () => (geo.location ? latLonToGrid4(geo.location.latitude, geo.location.longitude) : null),
    [geo.location]
  );
  const psk = usePskLive(grid4, source === 'psk', pskRetry);

  // Publish observed spot batches so useFavoriteAlerts (mounted in page.js)
  // can match them against favorites. The hook polls POTA/DXC on its own when
  // this tab is closed; these events keep it from fetching a source that is
  // already being polled here (and are the only way PSK spots reach it).
  useEffect(() => {
    if (pota.data?.length) eventBus.emit('spots:data', { source: 'pota', spots: pota.data });
  }, [pota.data]);
  useEffect(() => {
    if (dxc.data?.length) eventBus.emit('spots:data', { source: 'dxc', spots: dxc.data });
  }, [dxc.data]);
  useEffect(() => {
    if (psk.spots.length) eventBus.emit('spots:data', { source: 'psk', spots: psk.spots });
  }, [psk.spots]);

  const userPos = useMemo(
    () => (geo.location ? { lat: geo.location.latitude, lon: geo.location.longitude } : null),
    [geo.location]
  );

  // PSK band activity summary from the retained window, most active first.
  const pskBands = useMemo(() => {
    const counts = new Map();
    for (const s of psk.spots) {
      if (s.b) counts.set(s.b, (counts.get(s.b) || 0) + 1);
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [psk.spots]);

  const feed = source === 'pota' ? pota : source === 'dxc' ? dxc : null;
  const feedData = feed ? feed.data : null;

  const feedSpots = useMemo(() => {
    if (!feedData) return null;
    if (!favOnly) return feedData;
    return feedData.filter(s => favoriteMatcher.matchSpot(normalizeSpot(source, s)));
  }, [feedData, favOnly, favoriteMatcher, source]);

  const pskSpots = useMemo(() => {
    if (!favOnly) return psk.spots;
    return psk.spots.filter(s => favoriteMatcher.matchSpot(normalizeSpot('psk', s)));
  }, [psk.spots, favOnly, favoriteMatcher]);

  return {
    source, setSource,
    favOnly, setFavOnly, favoriteKeys, toggleFavorite,
    feed, feedData, feedSpots,
    geo, grid4, userPos,
    psk, pskSpots, pskBands, retryPsk: () => setPskRetry(n => n + 1),
  };
}

/** "just now" / "5 min ago" / "3 h ago" / "2 d ago" for a spot time (ms). */
export function spotAge(t, timeMs) {
  if (!Number.isFinite(timeMs)) return '';
  const min = Math.max(0, Math.round((Date.now() - timeMs) / 60000));
  if (min < 1) return t('spots.ageNow');
  if (min < 60) return t('spots.ageMinutes', { count: min });
  const h = Math.floor(min / 60);
  if (h < 24) return t('spots.ageHours', { count: h });
  return t('spots.ageDays', { count: Math.floor(h / 24) });
}

// POTA spotTime is UTC ISO 8601 without the Z suffix.
export const potaTime = iso => Date.parse(iso && !iso.endsWith('Z') ? `${iso}Z` : iso);
