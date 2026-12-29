import distanceKm from '@/functions/distanceKm';
import { ituToCoords } from '@/const/ituCoordinates';

export const SORT_KEYS = ['freq', 'name', 'location'];

// Natural (first-click) direction for each sort key.
export const DEFAULT_DIR = {
  freq: 'asc', // low → high
  name: 'asc', // A → Z
  location: 'asc', // near → far
};

/**
 * Pure, deterministic sort for EiBi station records. Never mutates the input.
 *
 * @param {Array} stations - filtered EiBi records (each has freqKHz, station, itu…)
 * @param {Object} opts
 * @param {'freq'|'name'|'location'} opts.key
 * @param {'asc'|'desc'} opts.dir
 * @param {{latitude:number, longitude:number}|null} opts.location - user location;
 *        required for the 'location' key. If absent, the sort falls back to
 *        frequency-ascending so the list is never empty or arbitrary.
 *
 * Rules common to every key:
 *  - Records that cannot be ranked (unknown transmitter country for 'location',
 *    empty name for 'name') ALWAYS sort to the bottom, regardless of direction.
 *  - Ties break by freqKHz ascending, giving a stable, frequency-ordered result.
 */
export default function sortEibiStations(stations, { key = 'freq', dir = 'asc', location = null } = {}) {
  const arr = stations.slice();

  let activeKey = key;
  let activeDir = dir;
  const hasLocation = location && typeof location.latitude === 'number' && typeof location.longitude === 'number';
  if (activeKey === 'location' && !hasLocation) {
    activeKey = 'freq';
    activeDir = 'asc';
  }

  const factor = activeDir === 'desc' ? -1 : 1;
  const byFreq = (a, b) => a.freqKHz - b.freqKHz;

  if (activeKey === 'location') {
    const user = { lat: location.latitude, lon: location.longitude };
    const dist = new Map();
    for (let i = 0; i < arr.length; i++) {
      const rec = arr[i];
      // Grouped records carry multiple transmitter countries (`itus`); rank the
      // group by its NEAREST member. Flat records fall back to their single itu.
      const codes = rec.itus && rec.itus.length ? rec.itus : [rec.itu];
      let best = Infinity;
      for (let j = 0; j < codes.length; j++) {
        const coords = ituToCoords(codes[j]);
        if (coords) {
          const d = distanceKm(user, coords);
          if (d < best) best = d;
        }
      }
      dist.set(rec, best);
    }
    arr.sort((a, b) => {
      const da = dist.get(a);
      const db = dist.get(b);
      if (da === Infinity || db === Infinity) {
        if (da === db) return byFreq(a, b);
        return da === Infinity ? 1 : -1; // unknown country → bottom
      }
      if (da !== db) return (da - db) * factor;
      return byFreq(a, b);
    });
    return arr;
  }

  if (activeKey === 'name') {
    arr.sort((a, b) => {
      const na = (a.station || '').trim();
      const nb = (b.station || '').trim();
      if (!na || !nb) {
        if (!na && !nb) return byFreq(a, b);
        return !na ? 1 : -1; // empty name → bottom
      }
      const cmp = na.localeCompare(nb, undefined, { sensitivity: 'base' });
      return cmp !== 0 ? cmp * factor : byFreq(a, b);
    });
    return arr;
  }

  // freq (default)
  arr.sort((a, b) => {
    if (a.freqKHz !== b.freqKHz) return (a.freqKHz - b.freqKHz) * factor;
    return (a.station || '').localeCompare(b.station || '');
  });
  return arr;
}
