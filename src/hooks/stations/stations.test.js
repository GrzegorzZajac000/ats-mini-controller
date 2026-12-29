import { act } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import parseEibiLine from '@/functions/parseEibiLine';
import { EIBI_STATIONS } from '../../../e2e/fixtures/eibi.mjs';
import { renderHookWithIntl } from '../../../tests/utils/render';
import useEibiList from './useEibiList';
import useSpotSources, { potaTime, spotAge } from './useSpotSources';

// Favorites live in IndexedDB; the lists only need the key set.
const favorites = vi.hoisted(() => ({ keys: new Set(), toggle: () => {} }));
vi.mock('@/hooks/useFavorites', () => ({ default: () => ({ favorites: [], keys: favorites.keys, toggle: favorites.toggle }) }));
// MQTT needs a broker; the PSK hook is exercised in its own tests.
vi.mock('@/hooks/usePskLive', () => ({ default: () => ({ status: 'idle', spots: [] }) }));

const STATIONS = EIBI_STATIONS.map(parseEibiLine).filter(Boolean);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  // Monday 12:30 UTC: Radio Australia (0800-1600) and Radio Österreich
  // (1200-1300 Mo-Fr) are on the air, as are the 24 h stations.
  vi.setSystemTime(new Date('2026-09-28T12:30:00Z'));
  favorites.keys = new Set();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useEibiList', () => {
  it('starts on air now, grouped by frequency, sorted by frequency, and tells the scanner', () => {
    const published = [];
    eventBus.on('eibi:filtered', list => published.push(list));
    const { result } = renderHookWithIntl(() => useEibiList(STATIONS));
    expect(result.current.onAirOnly).toBe(true);
    expect(result.current.sorted.map(g => g.freqKHz)).toEqual([4625, 5000, 6070, 9420, 9580, 11650]);
    expect(published.at(-1)).toHaveLength(6);

    act(() => vi.setSystemTime(new Date('2026-09-28T13:30:00Z')));
    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current.sorted.map(g => g.freqKHz)).not.toContain(11650);
  });

  it('search is debounced and matches station, language, target and ITU', () => {
    const { result } = renderHookWithIntl(() => useEibiList(STATIONS));
    act(() => result.current.setSearchInput('aus'));
    expect(result.current.filtered).toHaveLength(6);
    act(() => vi.advanceTimersByTime(200));
    expect(result.current.filtered.map(r => r.station)).toEqual(['Radio Australia']);
    act(() => result.current.clearSearch());
    expect(result.current.filtered).toHaveLength(6);
  });

  it('a band pick sets the kHz range; resetting brings back ALL', () => {
    const { result } = renderHookWithIntl(() => useEibiList(STATIONS));
    act(() => result.current.pickBand('31M'));
    expect(result.current.bandCustomized).toBe(true);
    expect(result.current.filtered.map(r => r.freqKHz)).toEqual([9420, 9580]);
    act(() => result.current.resetBand());
    expect(result.current.bandCustomized).toBe(false);
  });

  it('favorites only, and sort by name with the direction flipping on a second pick', () => {
    favorites.keys = new Set(['eibi|cfrx toronto|6070']);
    const { result } = renderHookWithIntl(() => useEibiList(STATIONS));
    act(() => result.current.setFavoritesOnly(true));
    expect(result.current.filtered.map(r => r.station)).toEqual(['CFRX Toronto']);
    act(() => result.current.setFavoritesOnly(false));
    act(() => result.current.pickSort('name'));
    const names = result.current.sorted.map(g => g.station);
    expect(names[0]).toBe('CFRX Toronto');
    act(() => result.current.pickSort('name'));
    expect(result.current.sortDir).toBe('desc');
    expect(result.current.sorted.map(g => g.station)).toEqual([...names].reverse());
  });
});

describe('useSpotSources', () => {
  it('only the selected source fetches, and its spots are published for the alerts', async () => {
    const fetch = vi.fn(async url => ({ ok: true, json: async () => ({ spots: [{ activator: 'K1ABC', freqKHz: 14074, freqHz: 14074000, mode: 'FT8', reference: 'US-0001', spotTime: '2026-09-28T12:25:00' }] }) , url }));
    vi.stubGlobal('fetch', fetch);
    const spots = [];
    eventBus.on('spots:data', batch => spots.push(batch));
    const { result } = renderHookWithIntl(() => useSpotSources());
    expect(result.current.source).toBe('eibi');
    expect(fetch).not.toHaveBeenCalled();
    await act(async () => result.current.setSource('pota'));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][0]).toBe('/api/pota');
    expect(result.current.feedSpots).toHaveLength(1);
    expect(spots.at(-1)).toMatchObject({ source: 'pota' });
  });

  it('spot ages read like the current UI', () => {
    const t = (key, values) => `${key}:${values?.count ?? ''}`;
    expect(spotAge(t, Date.now() - 20_000)).toBe('spots.ageNow:');
    expect(spotAge(t, Date.now() - 5 * 60_000)).toBe('spots.ageMinutes:5');
    expect(spotAge(t, potaTime('2026-09-28T09:30:00'))).toBe('spots.ageHours:3');
  });
});
