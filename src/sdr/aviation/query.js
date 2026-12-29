// App code (not a port).
//
// Queries over the aviation data built from OurAirports (public domain) by
// scripts/build-aviation-data.mjs. Pure: no DOM, no fetch of its own (the
// caller hands in `fetchJson(path) → Promise<json>`), plain Node, relative
// imports, so the data script and the unit tests use it as it is.
//
// Shapes (decoded tiles, see tiles.js):
//   Index    { schema: 1, sourceDate: 'YYYY-MM-DD', tiles: TileInfo[], codes }
//   TileInfo { id: 't40_0', bbox: [south, west, north, east], airports, frequencies, navaids }
//   Tile     { id, bbox, airports: Airport[], navaids: Navaid[] }
//   Airport  { ident, icao ('' unless it differs from ident), iata, name, city, country, lat, lon, type, tile, frequencies: Frequency[] }
//            type: 'small_airport' | 'medium_airport' | 'large_airport' | 'heliport' | 'seaplane_base'
//   Frequency { channel: '132.010', hz, spacing: 8.33 | 25 | null, band: 'vhf' | 'uhf',
//               code: 'TWR' | 'GND' | … | 'OTHER', raw, description }
//   nearestAirports / nearestNavaids take { limit, maxKm }: pass the radius
//   the tiles were loaded with, so an airport beyond it (whose own tile may
//   hold nearer ones that were not loaded) is never listed.
//   Navaid   { ident, name, type: 'VOR' | 'VOR-DME' | 'VORTAC' | 'NDB' | 'NDB-DME', hz, lat, lon, country, tile }

import { bearingDeg, haversineKm } from './geo.js';
import { DATA_PATH, SCHEMA, SIZE_PRIORITY, decodeTile } from './tiles.js';

const RAD = Math.PI / 180;

/** @returns {Promise<object>} the index ({ schema, sourceDate, tiles, codes }) */
export async function loadIndex(fetchJson) {
  const index = await fetchJson(`${DATA_PATH}index.json`);
  if (!index || index.schema !== SCHEMA) throw new Error(`aviation index: schema ${index?.schema} is not ${SCHEMA}`);
  // The file groups codes by tile ("t40_0": "BER CPH EDDB …"); callers get code → tile id.
  const codes = {};
  for (const [id, list] of Object.entries(index.codes ?? {})) {
    for (const code of String(list).split(' ')) if (code) codes[code] = id;
  }
  return { ...index, codes };
}

/** @returns {Promise<object>} one decoded tile */
export async function loadTile(fetchJson, id) {
  if (!/^t-?\d+_-?\d+$/.test(id)) throw new Error(`aviation tile: bad id ${id}`);
  return decodeTile(await fetchJson(`${DATA_PATH}${id}.json`));
}

// The shortest distance from a point to a lat/lon box. Parallels are small
// circles: the nearest point of one is on the point's own meridian. Meridians
// are great circles: the foot of the perpendicular sits at
// atan(tan φ / cos Δλ), clamped to the edge.
export function kmToBox(p, [south, west, north, east]) {
  const clampLat = lat => Math.min(north, Math.max(south, lat));
  const inLon = lon => {
    const d = (((lon - west) % 360) + 360) % 360;
    return d <= east - west;
  };
  let best = Infinity;
  if (inLon(p.lon)) best = haversineKm(p, { lat: clampLat(p.lat), lon: p.lon });
  for (const edge of [west, east]) {
    const dl = (((p.lon - edge + 540) % 360) - 180) * RAD;
    const foot = Math.cos(dl) > 0 ? Math.atan(Math.tan(p.lat * RAD) / Math.cos(dl)) / RAD : (p.lat >= 0 ? 90 : -90);
    best = Math.min(best, haversineKm(p, { lat: clampLat(foot), lon: edge }), haversineKm(p, { lat: south, lon: edge }), haversineKm(p, { lat: north, lon: edge }));
  }
  return best;
}

/** Tile ids whose box comes within radiusKm of the point, nearest first (ties by id). */
export function tilesNear(index, { lat, lon }, radiusKm = 250) {
  const p = { lat, lon };
  return index.tiles
    .map(t => ({ id: t.id, km: kmToBox(p, t.bbox) }))
    .filter(t => t.km <= radiusKm)
    .sort((a, b) => a.km - b.km || (a.id < b.id ? -1 : 1))
    .map(t => t.id);
}

const norm = code => (typeof code === 'string' ? code.trim().toUpperCase() : '');

/** ICAO / IATA (case-insensitive) → tile id | null */
export function findByCode(index, code) {
  const key = norm(code);
  if (!key) return null;
  return Object.hasOwn(index.codes, key) ? index.codes[key] : null;
}

/**
 * Airport by ident, ICAO or IATA code within loaded tiles → Airport | null.
 * A code two airports share goes to the one the index gave it: the larger
 * airport, then the first in tile-id and ident order (tiles.js claimCodes).
 */
export function airportByCode(tiles, code) {
  const key = norm(code);
  if (!key) return null;
  let best = null;
  let bestKey = null;
  for (const tile of tiles) {
    for (const a of tile.airports) {
      if (a.ident.toUpperCase() !== key && a.icao !== key && a.iata !== key) continue;
      const rank = [SIZE_PRIORITY[a.type] ?? 9, tile.id, a.ident];
      if (!best || rank[0] < bestKey[0] || (rank[0] === bestKey[0] && (rank[1] < bestKey[1] || (rank[1] === bestKey[1] && rank[2] < bestKey[2])))) {
        best = a;
        bestKey = rank;
      }
    }
  }
  return best;
}

function nearest(items, p, limit, maxKm, key) {
  const out = [];
  for (const item of items) {
    const km = haversineKm(p, item);
    if (km <= maxKm) out.push({ [key]: item, km, bearingDeg: bearingDeg(p, item) });
  }
  out.sort((a, b) => a.km - b.km || (a[key].ident < b[key].ident ? -1 : 1));
  return out.slice(0, limit);
}

/** → [{ airport, km, bearingDeg }] nearest first, within maxKm (default: no limit) */
export function nearestAirports(tiles, { lat, lon }, { limit = 6, maxKm = Infinity } = {}) {
  return nearest(tiles.flatMap(t => t.airports), { lat, lon }, limit, maxKm, 'airport');
}

/** → [{ navaid, km, bearingDeg }] nearest first, within maxKm */
export function nearestNavaids(tiles, { lat, lon }, { limit = 10, maxKm = 150 } = {}) {
  return nearest(tiles.flatMap(t => t.navaids), { lat, lon }, limit, maxKm, 'navaid');
}

// Letters NFD does not take apart (Ł, Ø, ß, …) folded by hand.
const FOLD = { ł: 'l', ø: 'o', đ: 'd', ð: 'd', þ: 'th', æ: 'ae', œ: 'oe', ß: 'ss', ı: 'i', ħ: 'h' };
export function foldText(text) {
  return String(text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[łøđðþæœßıħ]/g, c => FOLD[c]);
}

/** → Airport[]: exact ident / IATA first, then names that start with the text, then a word that does, then the rest. */
export function searchByName(tiles, text, { limit = 20 } = {}) {
  const q = foldText(text).trim();
  if (!q) return [];
  const ranked = [];
  for (const tile of tiles) {
    for (const a of tile.airports) {
      const ident = a.ident.toLowerCase();
      const iata = a.iata.toLowerCase();
      const name = foldText(a.name);
      const city = foldText(a.city);
      let rank;
      if (ident === q || iata === q) rank = 0;
      else if (name.startsWith(q)) rank = 1;
      else if (name.split(/[^\p{L}\p{N}]+/u).some(w => w.startsWith(q))) rank = 2;
      else if (name.includes(q) || city.includes(q) || ident.startsWith(q)) rank = 3;
      else continue;
      ranked.push({ a, rank, name });
    }
  }
  ranked.sort((x, y) => x.rank - y.rank || (x.name < y.name ? -1 : x.name > y.name ? 1 : x.a.ident < y.a.ident ? -1 : 1));
  return ranked.slice(0, limit).map(r => r.a);
}
