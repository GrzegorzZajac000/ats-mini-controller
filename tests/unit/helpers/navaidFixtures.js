// App code (not a port).
// Aviation tile fixtures for the `vor` navaid lookup tests: a small invented world in the
// shipped file layout (src/sdr/aviation/tiles.js header: public/data/aviation/v1/
// index.json and columnar tiles), with several navaids on the SAME frequency
// so the ident, then the distance, has to decide. Positions are made up (the
// idents are three-letter strings that are not real VORs). The geometry
// helpers are written here (haversine and initial bearing on a sphere of
// radius 6 371.0088 km) so a test checks the lookup against a second
// implementation. Imports nothing.

const RAD = Math.PI / 180;
const R_KM = 6371.0088;

export function distanceKm(a, b) {
  const dp = (b.lat - a.lat) * RAD;
  const dl = (b.lon - a.lon) * RAD;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dl / 2) ** 2;
  return 2 * R_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
/** Initial great-circle bearing from a to b, degrees clockwise from true north. */
export function trueBearingDeg(a, b) {
  const dl = (b.lon - a.lon) * RAD;
  const y = Math.sin(dl) * Math.cos(b.lat * RAD);
  const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos(dl);
  return ((Math.atan2(y, x) / RAD) + 360) % 360;
}
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/** A 4- or 6-character Maidenhead locator: its centre and four corners. */
export function locatorSquare(grid) {
  const g = String(grid).toUpperCase();
  let lon = (g.charCodeAt(0) - 65) * 20 - 180 + Number(g[2]) * 2;
  let lat = (g.charCodeAt(1) - 65) * 10 - 90 + Number(g[3]);
  let w = 2;
  let h = 1;
  if (g.length >= 6) {
    lon += (g.charCodeAt(4) - 65) * (5 / 60);
    lat += (g.charCodeAt(5) - 65) * (2.5 / 60);
    w = 5 / 60;
    h = 2.5 / 60;
  }
  return {
    centre: { lat: lat + h / 2, lon: lon + w / 2 },
    corners: [{ lat, lon }, { lat, lon: lon + w }, { lat: lat + h, lon }, { lat: lat + h, lon: lon + w }],
  };
}

/**
 * The worst difference, over the square's corners, between the bearing from `station` to the corner
 * and the bearing to the square's centre: how wrong a bearing to the centre can be for someone
 * standing anywhere in the square.
 */
export function bearingUncertaintyDeg(station, grid) {
  const { centre, corners } = locatorSquare(grid);
  const c = trueBearingDeg(station, centre);
  return Math.max(...corners.map(p => angDiff(trueBearingDeg(station, p), c)));
}

/** [ident, name, type, khz, lat, lon, country] */
const NAVAIDS = [
  // Around JN58 (48-49 N, 10-12 E), three on 115.200: the ident decides, the nearest breaks a tie.
  ['AAA', 'Alpha Test', 'VOR-DME', 115200, 48.35, 11.78, 'DE'],
  ['BBB', 'Bravo Test', 'VORTAC', 115200, 49.50, 8.55, 'DE'],
  ['CCC', 'Charlie Test', 'VOR', 115200, 47.60, 12.60, 'AT'],
  ['DDD', 'Delta Test', 'VOR', 115200, 53.60, 9.90, 'DE'], // 570 km north: outside the 300 km radius
  ['EEE', 'Echo Test', 'VOR', 116000, 48.60, 11.10, 'DE'], // another frequency, very near
  ['FFF', 'Foxtrot Test', 'NDB', 115200, 48.40, 11.00, 'DE'], // an NDB on the same number is not a VOR
  // Two on 114.350 with the SAME ident (a duplicate across countries): the nearer one.
  ['GGG', 'Golf Test North', 'VOR', 114350, 50.20, 11.00, 'DE'],
  ['GGG', 'Golf Test South', 'VOR', 114350, 46.10, 11.40, 'IT'],
  // Near the 0 degree meridian: a locator there needs both tiles (t40_0 and t40_-30).
  ['HHH', 'Hotel Test', 'VOR', 112300, 51.20, 0.45, 'GB'],
  ['III', 'India Test', 'VOR', 112300, 51.40, -1.90, 'GB'],
];

const TILE_LAT = 20;
const TILE_LON = 30;
function tileOf(lat, lon) {
  const south = Math.floor(lat / TILE_LAT) * TILE_LAT;
  const west = Math.floor(lon / TILE_LON) * TILE_LON;
  return `t${south}_${west}`;
}

/**
 * The fixture world.
 * Returns {
 *   index,              // the index.json object (schema 1, tiles with bbox, codes {})
 *   tileJson,           // { [tile id]: columnar tile object }
 *   navaids,            // [{ ident, name, type, khz, lat, lon, country, tile }]
 *   makeFetch(),        // -> { fetchJson(url), requests: string[] } resolving the fixture files by URL, rejecting anything else
 * }
 */
export function navaidFixture() {
  const byTile = new Map();
  for (const [ident, name, type, khz, lat, lon, country] of NAVAIDS) {
    const id = tileOf(lat, lon);
    if (!byTile.has(id)) byTile.set(id, []);
    byTile.get(id).push({ ident, name, type, khz, lat, lon, country, tile: id });
  }
  const tileJson = {};
  const tiles = [];
  for (const [id, list] of [...byTile].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const south = Number(/^t(-?\d+)_/.exec(id)[1]);
    const west = Number(/_(-?\d+)$/.exec(id)[1]);
    const bbox = [south, west, south + TILE_LAT, west + TILE_LON];
    tileJson[id] = {
      schema: 1,
      id,
      bbox,
      airports: { ident: [], icao: [], iata: [], name: [], city: [], country: [], lat: [], lon: [], type: [], freqs: [] },
      frequencies: { channel: [], code: [], raw: [], description: [] },
      navaids: {
        ident: list.map(x => x.ident), name: list.map(x => x.name), type: list.map(x => x.type), khz: list.map(x => x.khz),
        lat: list.map(x => x.lat), lon: list.map(x => x.lon), country: list.map(x => x.country),
      },
    };
    tiles.push({ id, bbox, airports: 0, frequencies: 0, navaids: list.length });
  }
  const index = { schema: 1, sourceDate: '2026-10-30', source: 'fixture', licence: 'none', tileLatDeg: TILE_LAT, tileLonDeg: TILE_LON, tiles, codes: {} };
  const files = { '/data/aviation/v1/index.json': index };
  for (const [id, json] of Object.entries(tileJson)) files[`/data/aviation/v1/${id}.json`] = json;
  return {
    index,
    tileJson,
    navaids: [...byTile.values()].flat(),
    makeFetch() {
      const requests = [];
      const fetchJson = async url => {
        requests.push(String(url));
        const path = String(url).replace(/^https?:\/\/[^/]+/, '');
        if (!(path in files)) throw new Error(`fixture: no file ${path}`);
        return JSON.parse(JSON.stringify(files[path]));
      };
      return { fetchJson, requests };
    },
  };
}
