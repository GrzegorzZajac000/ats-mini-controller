// App code (not a port).
// Navaid lookup for the `vor` decoder:
// the shipped aviation tiles (OurAirports, public domain; src/sdr/aviation)
// read through a `fetchJson` the caller hands in, exactly as adsb/aircraft.js
// does. It never imports aviation/load.js (React) and never fetches without a
// locator: the request names index.json and the 20° × 30° tiles near the
// locator CENTRE (nothing finer than a tile). Maidenhead locator rules:
// IARU / VHF Managers' Handbook (a 4-character square is 2° × 1°, 6 is 5′ × 2.5′).
import { bearingDeg, haversineKm } from '../../aviation/geo.js';
import { loadIndex, loadTile, tilesNear } from '../../aviation/query.js';

/** Tiles within this of the locator centre; a VOR further than this is not matched. */
export const LOOKUP_RADIUS_KM = 300;
const VOR_TYPE = /VOR/;

/** The corners, centre and half-extent (degrees) of a 4- or 6-character locator, else null. */
export function locatorSquare(grid) {
  if (typeof grid !== 'string' || !/^[A-R]{2}[0-9]{2}([A-X]{2})?$/i.test(grid)) return null;
  const g = grid.toUpperCase();
  let lon0 = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2;
  let lat0 = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]);
  let dLon = 2;
  let dLat = 1;
  if (g.length === 6) {
    lon0 += (g.charCodeAt(4) - 65) * (2 / 24);
    lat0 += (g.charCodeAt(5) - 65) * (1 / 24);
    dLon = 2 / 24;
    dLat = 1 / 24;
  }
  return { lat0, lon0, lat1: lat0 + dLat, lon1: lon0 + dLon, centre: { lat: lat0 + dLat / 2, lon: lon0 + dLon / 2 } };
}

/** Half the diagonal of the locator square, km (0 for no locator). */
export function locatorHalfDiagonalKm(grid) {
  const q = locatorSquare(grid);
  return q ? haversineKm(q.centre, { lat: q.lat0, lon: q.lon0 }) : 0;
}

const angDiff = (a, b) => Math.abs(((((a - b) % 360) + 540) % 360) - 180);

async function fetchJsonDefault(url) {
  const r = await fetch(url, { credentials: 'same-origin' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/**
 * @param {{ fetchJson?: (url: string) => Promise<object>, grid?: string|null }} options
 * @returns {{ match(freqHz: number, ident?: string|null): Promise<object|null>, setGrid(grid: string|null): void }}
 */
export function createNavaidLookup({ fetchJson = fetchJsonDefault, grid = null } = {}) {
  let square = locatorSquare(grid);
  let navaids = null; // Promise<Navaid[]|null> for the current square
  let failedAt = -Infinity;

  function load() {
    if (!square) return Promise.resolve(null);
    if (!navaids) {
      const home = square.centre;
      navaids = (async () => {
        const index = await loadIndex(fetchJson);
        const ids = tilesNear(index, home, LOOKUP_RADIUS_KM);
        const tiles = await Promise.all(ids.map(id => loadTile(fetchJson, id)));
        return tiles.flatMap(t => t.navaids.filter(n => VOR_TYPE.test(n.type)));
      })().catch(() => {
        navaids = null;
        failedAt = Date.now();
        return null;
      });
    }
    return navaids;
  }

  return {
    setGrid(next) {
      square = locatorSquare(next);
      navaids = null;
    },
    /** The navaid on `freqHz` named by `ident` (nearest among equal idents); without an ident only a lone candidate; else null. */
    async match(freqHz, ident = null) {
      if (!square || Date.now() - failedAt < 5_000) return null;
      const all = await load();
      if (!all) return null;
      const home = square.centre;
      const near = all
        .filter(n => n.hz === freqHz)
        .map(n => ({ n, km: haversineKm(n, home) }))
        .filter(c => c.km <= LOOKUP_RADIUS_KM)
        .sort((a, b) => a.km - b.km);
      const want = typeof ident === 'string' && ident ? ident.toUpperCase() : null;
      // The localizer's optional leading "I" (Annex 10 §3.1.3.9) is never part of a VOR ident.
      const pick = want ? near.filter(c => c.n.ident.toUpperCase() === want) : (near.length === 1 ? near : []);
      const best = pick[0];
      if (!best) return null;
      const { n, km } = best;
      const bearing = bearingDeg(n, home);
      // The receiver is somewhere in the square: the bearing to its worst corner bounds the error.
      let uncertainty = 0;
      for (const lat of [square.lat0, square.lat1]) for (const lon of [square.lon0, square.lon1]) uncertainty = Math.max(uncertainty, angDiff(bearingDeg(n, { lat, lon }), bearing));
      return {
        ident: n.ident,
        name: n.name,
        type: n.type,
        lat: n.lat,
        lon: n.lon,
        km,
        bearingFromStationDeg: bearing,
        uncertaintyDeg: uncertainty,
      };
    },
  };
}
