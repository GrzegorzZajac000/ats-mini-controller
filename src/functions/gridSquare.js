// Maidenhead locator maths. Pure and dependency-free on purpose: this module is
// imported both by the app (through the @/ alias) and by plain-Node scripts,
// which resolve neither the alias nor extensionless specifiers.
//
// Cell sizes: field 20 deg lon x 10 deg lat, square 2 deg x 1 deg,
// subsquare 5 min x 2.5 min (~5 x 2.5 km at mid latitudes).

const FIELD = 'ABCDEFGHIJKLMNOPQR';
const SUB = 'abcdefghijklmnopqrstuvwx';

// Module-local, not exported: `isGrid6` is the whole public surface for grid-6
// validation (the module exports other functions, but none of them is a second
// way to ask this question), and no caller in the app, the worker bundle or the
// test suite has ever wanted the pattern itself. It was exported and
// unimported, which reads as a contract this module does not actually have.
const GRID6_RE = /^[A-R]{2}[0-9]{2}[a-x]{2}$/;

export function isGrid6(value) {
  return typeof value === 'string' && GRID6_RE.test(value);
}

export function gridFromLatLon(lat, lon, precision = 6) {
  // Clamp rather than throw: a caller feeding 90.0 exactly would otherwise fall
  // off the end of the field table.
  const adjLat = Math.min(Math.max(lat, -90), 89.99999) + 90;
  const adjLon = Math.min(Math.max(lon, -180), 179.99999) + 180;

  const f1 = FIELD[Math.floor(adjLon / 20)];
  const f2 = FIELD[Math.floor(adjLat / 10)];
  const s1 = Math.floor((adjLon % 20) / 2);
  const s2 = Math.floor(adjLat % 10);
  const square = `${f1}${f2}${s1}${s2}`;
  if (precision === 4) return square;

  const t1 = SUB[Math.floor(((adjLon % 2) / 2) * 24)];
  const t2 = SUB[Math.floor((adjLat % 1) * 24)];
  return `${square}${t1}${t2}`;
}

export function grid4(grid) {
  return String(grid || '').slice(0, 4).toUpperCase();
}

// Case-insensitive shapes, used only to reject malformed input below.
// GRID6_RE — and therefore isGrid6 — stays case-SENSITIVE on purpose: it is
// the write-time gate on a submitted locator, where the canonical spelling is
// part of what is being validated. Reading a locator back is a different job,
// and every caller here already normalises case.
const GRID4_ANY_CASE_RE = /^[A-R]{2}[0-9]{2}$/i;
const GRID6_ANY_CASE_RE = /^[A-R]{2}[0-9]{2}[A-X]{2}$/i;

/**
 * Centre of a 4- or 6-character locator, or `null` if `grid` is neither.
 *
 * The null is the point. This used to index into the string unconditionally,
 * so '', 'nonsense' and 'JN58!!' all produced `{lat: NaN, lon: NaN}` and
 * distanceKm turned that into a NaN distance — which a `d <= radius` test
 * answers `false` to, silently dropping the row instead of reporting that its
 * locator could not be read. Write-time isGrid6 validation is why no live
 * caller reaches this today; it is not a reason for the read path to fail
 * quietly if one ever does.
 */
export function gridCenter(grid) {
  const g = String(grid || '');
  if (!GRID4_ANY_CASE_RE.test(g) && !GRID6_ANY_CASE_RE.test(g)) return null;
  const upper = g.toUpperCase();
  let lon = (upper.charCodeAt(0) - 65) * 20 - 180;
  let lat = (upper.charCodeAt(1) - 65) * 10 - 90;
  lon += Number(upper[2]) * 2;
  lat += Number(upper[3]) * 1;

  if (g.length >= 6) {
    const lower = g.toLowerCase();
    lon += (lower.charCodeAt(4) - 97) * (2 / 24) + (2 / 24) / 2;
    lat += (lower.charCodeAt(5) - 97) * (1 / 24) + (1 / 24) / 2;
  } else {
    lon += 1;
    lat += 0.5;
  }
  return { lat, lon };
}

const EARTH_RADIUS_KM = 6371;

/**
 * Great-circle distance between two locator centres, or `null` if either
 * locator is unreadable. Callers must test for null explicitly — `null <= 100`
 * coerces to `0 <= 100` and is TRUE, so a `d <= radius` comparison that skips
 * the check would include exactly the rows it cannot place.
 */
export function distanceKm(gridA, gridB) {
  const a = gridCenter(gridA);
  const b = gridCenter(gridB);
  if (!a || !b) return null;
  const toRad = deg => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}
