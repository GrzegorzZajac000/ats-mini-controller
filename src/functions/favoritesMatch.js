import config from '@/const/config';

// POTA spotTime is UTC ISO 8601 without the Z suffix; DXC time already carries
// it. NaN for a missing or malformed stamp — callers treat that as age unknown.
function parseSpotTime(iso) {
  if (!iso) return NaN;
  return Date.parse(iso.endsWith('Z') ? iso : `${iso}Z`);
}

/**
 * Normalize a raw spot row from any source into the common shape the
 * favorite matcher and the alert toasts consume.
 *
 * @param {'pota'|'dxc'|'psk'} source Spot feed the row came from
 * @param {Object} s Raw spot row as delivered by the feed
 * @returns {{callsign: string, freqKHz: number, freqHz: number, mode: string, timeMs: number}|null}
 */
export function normalizeSpot(source, s) {
  if (!s) return null;
  switch (source) {
    case 'pota':
      return { callsign: s.activator || '', freqKHz: s.freqKHz, freqHz: s.freqHz, mode: s.mode || '', timeMs: parseSpotTime(s.spotTime) };
    case 'dxc':
      return { callsign: s.dx || '', freqKHz: s.freqKHz, freqHz: s.freqHz, mode: s.mode || '', timeMs: parseSpotTime(s.time) };
    case 'psk':
      // PSK spots carry Hz in `f`, epoch seconds in `t`; sender callsign is `sc`.
      return { callsign: s.sc || '', freqKHz: Math.round(s.f / 100) / 10, freqHz: s.f, mode: s.md || '', timeMs: s.t * 1000 };
    default:
      return null;
  }
}

/**
 * Build a matcher from the favorites list. A spot matches when its callsign
 * equals a favorited callsign (exact, case-insensitive), or its frequency is
 * within ±freqToleranceKHz of a favorited EiBi station's frequency.
 *
 * @param {Array} favorites Favorite records from FavoritesService
 * @returns {{isEmpty: boolean, matchSpot: function}}
 */
export function buildFavoriteMatcher(favorites) {
  const callsigns = new Set();
  const freqs = [];
  for (const f of favorites || []) {
    if (f.type === 'callsign' && f.callsign) {
      callsigns.add(f.callsign.toUpperCase());
    } else if (f.type === 'eibi' && Number.isFinite(f.freqKHz)) {
      freqs.push(f);
    }
  }
  const tol = config.favorites.freqToleranceKHz;
  return {
    isEmpty: callsigns.size === 0 && freqs.length === 0,
    /**
     * @param {Object|null} norm Normalized spot (see normalizeSpot)
     * @returns {{by: 'callsign'|'freq', label: string}|null}
     */
    matchSpot(norm) {
      if (!norm) return null;
      if (norm.callsign && callsigns.has(norm.callsign.toUpperCase())) {
        return { by: 'callsign', label: norm.callsign };
      }
      if (Number.isFinite(norm.freqKHz)) {
        for (const fav of freqs) {
          if (Math.abs(norm.freqKHz - fav.freqKHz) <= tol) {
            return { by: 'freq', label: fav.station || norm.callsign };
          }
        }
      }
      return null;
    },
  };
}
