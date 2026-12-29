// App code (not a port).
// Maidenhead locators for the map's receiver: the
// views' own reader, because @/functions/gridSquare is on no SDR chunk
// (the shared-chunk re-split trap; the encoder is written the same way, map/mapProjection.js).

const LOCATOR_RE = /^([A-R]{2})([0-9]{2})([A-X]{2})?$/i;

/** "ko02ME" → "KO02me"; null for anything that is not 4 or 6 characters of a locator. */
export function normalizeLocator(text) {
  const match = LOCATOR_RE.exec(String(text ?? '').trim());
  if (!match) return null;
  return `${match[1].toUpperCase()}${match[2]}${match[3] ? match[3].toLowerCase() : ''}`;
}

/** The centre of a 4- or 6-character locator as { lat, lon }, else null. */
export function locatorCentre(text) {
  const grid = normalizeLocator(text);
  if (!grid) return null;
  const A = 'A'.charCodeAt(0);
  const a = 'a'.charCodeAt(0);
  let lon = (grid.charCodeAt(0) - A) * 20 - 180 + Number(grid[2]) * 2;
  let lat = (grid.charCodeAt(1) - A) * 10 - 90 + Number(grid[3]);
  if (grid.length === 6) {
    lon += (grid.charCodeAt(4) - a) * (2 / 24) + 1 / 24;
    lat += (grid.charCodeAt(5) - a) * (1 / 24) + 1 / 48;
  } else {
    lon += 1;
    lat += 0.5;
  }
  return { lat, lon };
}

const EARTH_KM = 6371.0088;
const rad = deg => (deg * Math.PI) / 180;

/** Great-circle distance in km between two { lat, lon } (haversine). */
export function distanceKm(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
