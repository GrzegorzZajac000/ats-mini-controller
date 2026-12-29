// App code (not a port).
//
// The aviation data's file layout, shared by scripts/build-aviation-data.mjs
// (which writes it) and query.js (which reads it). Plain Node, relative
// imports only.
//
// public/data/aviation/v1/index.json
//   { schema: 1, sourceDate, source, licence, tileLatDeg, tileLonDeg,
//     tiles: [{ id, bbox: [south, west, north, east], airports, frequencies, navaids }],
//     codes: { tile id: 'CODE CODE …' } }   (ICAO and IATA, sorted; loadIndex expands it)
// public/data/aviation/v1/<tile id>.json, columnar (one array per field):
//   { schema: 1, id, bbox,
//     airports:    { ident, iata, name, city, country, lat, lon, type, freqs },
//     frequencies: { channel, code, raw, description },
//     navaids:     { ident, name, type, khz, lat, lon, country } }
// `airports.icao[i]` is the published ICAO code only where it differs from
// the ident, else ''. `airports.freqs[i]` is how many rows of `frequencies`, in order, belong to
// airport i. `type` is one letter (TYPE_LETTERS). Rows are sorted by ident.

import { channelToHz, UHF_LOW_HZ } from './channels.js';

export const SCHEMA = 1;
export const DATA_PATH = '/data/aviation/v1/';
export const TILE_LAT_DEG = 20;
export const TILE_LON_DEG = 30;

/** Size budgets, bytes. Gzip sizes are gzip -9 of each file as committed. */
export const BUDGETS = Object.freeze({
  indexGzip: 50 * 1024,
  tileGzip: 80 * 1024,
  totalGzip: 700 * 1024,
  totalRaw: 3 * 1024 * 1024,
});

export const AIRPORT_TYPES = Object.freeze(['small_airport', 'medium_airport', 'large_airport', 'heliport', 'seaplane_base']);
export const TYPE_LETTERS = Object.freeze({ small_airport: 'S', medium_airport: 'M', large_airport: 'L', heliport: 'H', seaplane_base: 'W' });
const LETTER_TYPES = Object.freeze(Object.fromEntries(Object.entries(TYPE_LETTERS).map(([k, v]) => [v, k])));

/** The fixed frequency vocabulary, in the order an airport's rows are listed. */
export const FREQUENCY_CODES = Object.freeze(['TWR', 'GND', 'APP', 'DEP', 'ATIS', 'DEL', 'CTAF', 'UNIC', 'AFIS', 'AG', 'FSS', 'CNTR', 'OPS', 'OTHER']);
export const NAVAID_TYPES = Object.freeze(['VOR', 'VOR-DME', 'VORTAC', 'NDB', 'NDB-DME']);

export const COLUMNS = Object.freeze({
  airports: Object.freeze(['ident', 'icao', 'iata', 'name', 'city', 'country', 'lat', 'lon', 'type', 'freqs']),
  frequencies: Object.freeze(['channel', 'code', 'raw', 'description']),
  navaids: Object.freeze(['ident', 'name', 'type', 'khz', 'lat', 'lon', 'country']),
});

/** The id of the tile holding a point: its south-west corner, "t40_0". Lat 90 belongs to the top band. */
export function tileId(lat, lon) {
  const south = Math.floor(Math.min(lat, 89.999999) / TILE_LAT_DEG) * TILE_LAT_DEG;
  const wrapped = ((((lon + 180) % 360) + 360) % 360) - 180;
  const west = Math.floor(wrapped / TILE_LON_DEG) * TILE_LON_DEG;
  return `t${south + 0}_${west + 0}`;
}

/** [south, west, north, east], clipped to the globe. */
export function tileBbox(id) {
  const m = /^t(-?\d+)_(-?\d+)$/.exec(id);
  if (!m) return null;
  const south = Number(m[1]);
  const west = Number(m[2]);
  return [Math.max(south, -90), west, Math.min(south + TILE_LAT_DEG, 90), west + TILE_LON_DEG];
}

// Which airport a shared code belongs to: the larger one, then the first in
// tile-id and ident order. The data script and airportByCode() both use it.
export const SIZE_PRIORITY = Object.freeze({ large_airport: 0, medium_airport: 1, small_airport: 2, heliport: 3, seaplane_base: 4 });
const ICAO_LIKE = /^[A-Z]{4}$/;

/** The index codes of an airport: an ICAO-like ident, a differing ICAO code, the IATA code. */
export function codesOf({ ident, icao, iata }) {
  return [ICAO_LIKE.test(ident) ? ident : '', icao, iata].filter(Boolean);
}

/**
 * Code → tile id, from tiles in their columnar form, sorted by id.
 * @param {{ id: string, airports: object }[]} tiles
 */
export function claimCodes(tiles) {
  const held = new Map();
  for (const tile of tiles) {
    const a = tile.airports;
    for (let i = 0; i < a.ident.length; i += 1) {
      const priority = SIZE_PRIORITY[LETTER_TYPES[a.type[i]]] ?? 9;
      for (const code of codesOf({ ident: a.ident[i], icao: a.icao[i], iata: a.iata[i] })) {
        const prev = held.get(code);
        if (!prev || priority < prev.priority) held.set(code, { id: tile.id, priority });
      }
    }
  }
  return new Map([...held].map(([code, { id }]) => [code, id]));
}

/** A tile file → { id, bbox, airports: Airport[], navaids: Navaid[] } (shapes in query.js). */
export function decodeTile(json) {
  if (!json || json.schema !== SCHEMA) throw new Error(`aviation tile: schema ${json?.schema} is not ${SCHEMA}`);
  const a = json.airports;
  const f = json.frequencies;
  const n = json.navaids;
  const airports = [];
  let k = 0;
  for (let i = 0; i < a.ident.length; i += 1) {
    const frequencies = [];
    for (let j = 0; j < a.freqs[i]; j += 1, k += 1) {
      const conv = channelToHz(f.channel[k]);
      if (!conv) continue;
      frequencies.push({
        channel: f.channel[k], hz: conv.hz, spacing: conv.spacing, band: conv.hz >= UHF_LOW_HZ ? 'uhf' : 'vhf',
        code: f.code[k], raw: f.raw[k], description: f.description[k],
      });
    }
    airports.push({
      ident: a.ident[i], icao: a.icao[i], iata: a.iata[i], name: a.name[i], city: a.city[i], country: a.country[i],
      lat: a.lat[i], lon: a.lon[i], type: LETTER_TYPES[a.type[i]] ?? 'small_airport', tile: json.id, frequencies,
    });
  }
  const navaids = n.ident.map((ident, i) => ({
    ident, name: n.name[i], type: n.type[i], hz: n.khz[i] * 1000, lat: n.lat[i], lon: n.lon[i], country: n.country[i], tile: json.id,
  }));
  return { id: json.id, bbox: json.bbox, airports, navaids };
}
