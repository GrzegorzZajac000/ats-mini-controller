// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the ADS-B clean-room specification
// (CPR: NL table, global airborne with the XZ erratum, local
// airborne and surface). The track rules are aircraft.js's.

const NZ = 15;
const TWO17 = 131_072;

/** The transition latitude for NL = 2 … 59 (index NL), from the formula. */
const LAT_NL = new Float64Array(60);
{
  const t = 1 - Math.cos(Math.PI / (2 * NZ));
  for (let nl = 2; nl < 60; nl++) LAT_NL[nl] = (180 / Math.PI) * Math.acos(Math.sqrt(t / (1 - Math.cos((2 * Math.PI) / nl))));
}

/** The largest NL whose transition latitude is above |lat|. */
export function cprNL(lat) {
  const a = Math.abs(lat);
  if (a < LAT_NL[59]) return 59;
  if (a >= 87) return 1;
  for (let nl = 58; nl >= 2; nl--) if (LAT_NL[nl] > a) return nl;
  return 1;
}

const mod = (x, y) => x - y * Math.floor(x / y);
// Longitudes fall in [−180°, 180°). A local decode against a reference
// near −180° can land below it as well, so both ends wrap.
const normLon = lon => (lon >= 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);

/**
 * An even (xz0, yz0) and an odd (xz1, yz1) airborne message; `oddLast`
 * says which came last (its position is the result). → { lat, lon }, or null
 * when the pair straddles an NL change or the latitude is out of range.
 */
export function cprGlobal(xz0, yz0, xz1, yz1, oddLast) {
  const j = Math.floor((59 * yz0 - 60 * yz1) / TWO17 + 0.5);
  let lat0 = 6 * (mod(j, 60) + yz0 / TWO17);
  let lat1 = (360 / 59) * (mod(j, 59) + yz1 / TWO17);
  if (lat0 >= 270) lat0 -= 360;
  if (lat1 >= 270) lat1 -= 360;
  const nl = cprNL(lat0);
  if (nl !== cprNL(lat1)) return null;
  const i = oddLast ? 1 : 0;
  const lat = i ? lat1 : lat0;
  if (Math.abs(lat) > 90) return null;
  const n = Math.max(nl - i, 1);
  const m = Math.floor(((xz0 * (nl - 1)) - (xz1 * nl)) / TWO17 + 0.5);
  const lon = (360 / n) * (mod(m, n) + (i ? xz1 : xz0) / TWO17);
  return { lat, lon: normLon(lon) };
}

/**
 * One message against a reference (lat, lon) within 180 NM (airborne)
 * or 45 NM (surface, `surface` true: a 90° span). → { lat, lon }, or null
 * when the latitude lands past a pole (|lat| > 90°; The caller
 * treats it like a failed jump check).
 */
export function cprLocal(xz, yz, odd, refLat, refLon, surface = false) {
  const span = surface ? 90 : 360;
  const i = odd ? 1 : 0;
  const dLat = span / (60 - i);
  const j = Math.floor(refLat / dLat) + Math.floor(0.5 + mod(refLat, dLat) / dLat - yz / TWO17);
  const lat = dLat * (j + yz / TWO17);
  if (Math.abs(lat) > 90) return null;
  const n = cprNL(lat) - i;
  const dLon = n > 0 ? span / n : span;
  const m = Math.floor(refLon / dLon) + Math.floor(0.5 + mod(refLon, dLon) / dLon - xz / TWO17);
  return { lat, lon: normLon(dLon * (m + xz / TWO17)) };
}
