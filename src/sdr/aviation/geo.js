// App code (not a port).
//
// Location helpers for Aviation: a typed Maidenhead locator or "lat, lon"
// (either decimal sign), great-circle distance and initial bearing.

export const EARTH_RADIUS_KM = 6371.0088;
const RAD = Math.PI / 180;

const LOCATOR = /^([A-R]{2})(\d{2})([A-X]{2})?$/;
const NUM = '([+-]?\\d+(?:[.,]\\d+)?)';
const PAIR = new RegExp(`^${NUM}\\s*(?:[,;]\\s*|\\s+)${NUM}$`);

/**
 * @param {string} text
 * @returns {{ lat: number, lon: number } | null}
 */
export function parseLocation(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim();
  const loc = LOCATOR.exec(t.toUpperCase());
  if (loc) {
    const [field, square, sub] = [loc[1], loc[2], loc[3]];
    let lon = (field.charCodeAt(0) - 65) * 20 - 180 + Number(square[0]) * 2;
    let lat = (field.charCodeAt(1) - 65) * 10 - 90 + Number(square[1]);
    if (sub) {
      lon += (sub.charCodeAt(0) - 65) * (5 / 60) + 2.5 / 60;
      lat += (sub.charCodeAt(1) - 65) * (2.5 / 60) + 1.25 / 60;
    } else {
      lon += 1;
      lat += 0.5;
    }
    return { lat, lon };
  }
  const pair = PAIR.exec(t);
  if (!pair) return null;
  const lat = Number(pair[1].replace(',', '.'));
  const lon = Number(pair[2].replace(',', '.'));
  if (!(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) return null;
  return { lat, lon };
}

/** Great-circle distance in km. */
export function haversineKm(a, b) {
  const p1 = a.lat * RAD;
  const p2 = b.lat * RAD;
  const dp = p2 - p1;
  const dl = (b.lon - a.lon) * RAD;
  const x = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** Initial bearing from a to b, degrees clockwise from north, 0 ≤ deg < 360. */
export function bearingDeg(a, b) {
  const p1 = a.lat * RAD;
  const p2 = b.lat * RAD;
  const dl = (b.lon - a.lon) * RAD;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  const deg = Math.atan2(y, x) / RAD;
  return (deg + 360) % 360;
}
