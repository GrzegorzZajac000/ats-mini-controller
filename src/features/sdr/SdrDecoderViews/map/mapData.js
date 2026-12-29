// App code (not a port).
// The decoder map's basemap: Natural Earth 1:50m land, coastline and land
// borders (public domain), built by scripts/build-map-data.mjs into ONE
// static file. It is fetched on the first map open only:
// never imported (an imported JSON would ride a chunk and the precache), and
// the session keeps the decoded copy. A failed load is forgotten, so the
// next open tries again.

export const MAP_DATA_URL = '/data/map/v1/ne50m.json';
export const MAP_DATA_VERSION = 1;
export const MAP_LAYERS = Object.freeze(['land', 'coast', 'borders']);

/**
 * @typedef {{ coords: Float64Array, bbox: number[] }} MapLine
 *   coords [lon, lat, lon, lat, …] in degrees, bbox [west, south, east, north]
 * @typedef {{ v: 1, source: { name: string, version: string, scale: string, url: string },
 *   layers: { land: MapLine[], coast: MapLine[], borders: MapLine[] } }} MapData
 */

function decodeLine(ints, inverse, quant) {
  if (!Array.isArray(ints) || ints.length < 4 || ints.length % 2) throw new Error('map data: bad line');
  const coords = new Float64Array(ints.length);
  let x = 0;
  let y = 0;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (let i = 0; i < ints.length; i += 2) {
    x += ints[i];
    y += ints[i + 1];
    // Sum the integers, scale each point once: no drift along a long line.
    const lon = inverse ? x / inverse : x * quant;
    const lat = inverse ? y / inverse : y * quant;
    coords[i] = lon;
    coords[i + 1] = lat;
    if (lon < west) west = lon;
    if (lon > east) east = lon;
    if (lat < south) south = lat;
    if (lat > north) north = lat;
  }
  return { coords, bbox: [west, south, east, north] };
}

/** @returns {MapData} */
export function decodeMapData(json) {
  if (!json || typeof json !== 'object') throw new Error('map data: not an object');
  if (json.v !== MAP_DATA_VERSION) throw new Error(`map data: unknown version ${json.v}`);
  const { quant } = json;
  if (!(typeof quant === 'number' && quant > 0 && quant <= 1)) throw new Error('map data: bad quant');
  const recip = 1 / quant;
  const inverse = Math.abs(recip - Math.round(recip)) < 1e-9 ? Math.round(recip) : 0;
  const layers = {};
  for (const name of MAP_LAYERS) {
    const lines = json.layers?.[name];
    if (!Array.isArray(lines)) throw new Error(`map data: no ${name} layer`);
    layers[name] = lines.map(line => decodeLine(line, inverse, quant));
  }
  const source = json.source ?? {};
  return {
    v: MAP_DATA_VERSION,
    source: { name: String(source.name ?? ''), version: String(source.version ?? ''), scale: String(source.scale ?? ''), url: String(source.url ?? '') },
    layers,
  };
}

let pending = null;

/** @returns {Promise<MapData>} one fetch per session; the same promise to every caller */
export function loadMapData() {
  if (!pending) {
    pending = (async () => {
      const response = await fetch(MAP_DATA_URL);
      if (!response.ok) throw new Error(`map data: HTTP ${response.status}`);
      return decodeMapData(await response.json());
    })();
    pending.catch(() => {
      pending = null;
    });
  }
  return pending;
}

/** Tests only. */
export function resetMapData() {
  pending = null;
}
