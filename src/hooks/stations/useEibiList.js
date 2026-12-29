'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import eventBus from '@/class/EventBus';
import { BAND_ORDER } from '@/const/bands';
import groupEibiStations from '@/functions/groupEibiStations';
import isOnAirNow, { utcMinuteOfDay, utcWeekday } from '@/functions/isOnAirNow';
import sortEibiStations, { DEFAULT_DIR } from '@/functions/sortEibiStations';
import useFavorites from '@/hooks/useFavorites';
import useGeolocation from '@/hooks/useGeolocation';
import { eibiFavoriteKey } from '@/services/FavoritesService';

const SEARCH_DEBOUNCE_MS = 200;
const ON_AIR_TICK_MS = 30000;

export const SORT_KEYS = ['freq', 'name', 'location'];
export const SW_BANDS = BAND_ORDER.filter(b => b.maxHz <= 30000000 && b.minHz >= 150000);
export const DEFAULT_BAND = 'ALL';
const ALL_BAND = SW_BANDS.find(b => b.key === DEFAULT_BAND);
export const DEFAULT_FREQ_MIN = ALL_BAND ? String(Math.floor(ALL_BAND.minHz / 1000)) : '';
export const DEFAULT_FREQ_MAX = ALL_BAND ? String(Math.ceil(ALL_BAND.maxHz / 1000)) : '';

/**
 * The EiBi list's state and derivation, shared by the current UI's EibiTab
 * and the redesign's station list: search (debounced), on-air-only,
 * favorites-only, band and kHz range, sort (by distance asks for the
 * location), grouping of stations that share a frequency and which groups
 * are expanded. The on-air flags follow the UTC clock (re-evaluated every
 * 30 s). The filtered list is published as `eibi:filtered` for the Station
 * Scanner. Moved here unchanged from EibiTab.js.
 */
export default function useEibiList(stations) {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [onAirOnly, setOnAirOnly] = useState(true);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [bandKey, setBandKey] = useState(DEFAULT_BAND);
  const [freqMin, setFreqMin] = useState(DEFAULT_FREQ_MIN);
  const [freqMax, setFreqMax] = useState(DEFAULT_FREQ_MAX);
  const [nowTick, setNowTick] = useState(0);
  const [sortKey, setSortKey] = useState('freq');
  const [sortDir, setSortDir] = useState('asc');
  const [groupDuplicates, setGroupDuplicates] = useState(true);
  const [expanded, setExpanded] = useState(() => new Set());

  const { location, loading: geoLoading, error: geoError, detectLocation } = useGeolocation();
  const { keys: favoriteKeys, toggle: toggleFavorite } = useFavorites();

  const toggleExpand = useCallback(key => {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  useEffect(() => {
    if (searchInput === search) return;
    const t = setTimeout(() => setSearch(searchInput), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(t);
  }, [searchInput, search]);

  useEffect(() => {
    const id = setInterval(() => setNowTick(n => n + 1), ON_AIR_TICK_MS);
    return () => clearInterval(id);
  }, []);

  const pickBand = key => {
    setBandKey(key);
    if (!key) return;
    const band = SW_BANDS.find(b => b.key === key);
    if (!band) return;
    setFreqMin(String(Math.floor(band.minHz / 1000)));
    setFreqMax(String(Math.ceil(band.maxHz / 1000)));
  };

  const pickSort = key => {
    if (key === sortKey) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(DEFAULT_DIR[key] || 'asc');
    }
    // Selecting "Location" without a stored location triggers the official
    // browser geolocation permission prompt; the sort recomputes once it lands.
    if (key === 'location' && !location && !geoLoading) {
      detectLocation();
    }
  };

  const utcMin = useMemo(() => utcMinuteOfDay(), [nowTick]); // eslint-disable-line react-hooks/exhaustive-deps
  const utcDay = useMemo(() => utcWeekday(), [nowTick]); // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const lo = freqMin ? parseFloat(freqMin) : null;
    const hi = freqMax ? parseFloat(freqMax) : null;

    const out = [];
    for (let i = 0; i < stations.length; i++) {
      const r = stations[i];
      if (lo !== null && r.freqKHz < lo) continue;
      if (hi !== null && r.freqKHz > hi) continue;
      if (onAirOnly && !isOnAirNow(r, utcMin, utcDay)) continue;
      if (favoritesOnly && !favoriteKeys.has(eibiFavoriteKey(r))) continue;
      if (q) {
        const hay = (r.station + ' ' + r.language + ' ' + r.target + ' ' + r.itu).toLowerCase();
        if (hay.indexOf(q) === -1) continue;
      }
      out.push(r);
    }
    return out;
  }, [stations, search, onAirOnly, favoritesOnly, favoriteKeys, freqMin, freqMax, utcMin, utcDay]);

  // Publish the current filtered list so the Station Scanner can read it
  // without threading props through the memo-wrapped sidebar.
  useEffect(() => {
    eventBus.emit('eibi:filtered', filtered);
  }, [filtered]);

  const groups = useMemo(
    () => (groupDuplicates ? groupEibiStations(filtered) : null),
    [groupDuplicates, filtered]
  );

  const listItems = groupDuplicates ? groups : filtered;

  const sorted = useMemo(
    () => sortEibiStations(listItems, { key: sortKey, dir: sortDir, location }),
    [listItems, sortKey, sortDir, location]
  );

  const totalStations = useMemo(
    () => (groups ? groups.reduce((n, g) => n + g.stations.length, 0) : 0),
    [groups]
  );

  const clearSearch = () => {
    setSearchInput('');
    setSearch('');
  };
  const resetBand = () => pickBand(DEFAULT_BAND);
  const bandCustomized = bandKey !== DEFAULT_BAND || freqMin !== DEFAULT_FREQ_MIN || freqMax !== DEFAULT_FREQ_MAX;

  return {
    searchInput, setSearchInput, search, clearSearch,
    onAirOnly, setOnAirOnly, favoritesOnly, setFavoritesOnly,
    bandKey, pickBand, freqMin, setFreqMin, freqMax, setFreqMax, resetBand, bandCustomized,
    sortKey, sortDir, pickSort,
    // Location sort needs a fix; until one exists the list falls back to frequency.
    locationSortPending: sortKey === 'location' && !location,
    geoLoading, geoError,
    groupDuplicates, setGroupDuplicates, expanded, toggleExpand,
    utcMin, utcDay,
    filtered, groups, sorted, totalStations,
    favoriteKeys, toggleFavorite,
  };
}
