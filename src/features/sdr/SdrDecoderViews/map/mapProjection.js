// App code (not a port).
// The decoder map's projection: equirectangular round the view centre with
// longitude scaled by cos(lat0). Pure: no DOM, no React.
//
// A view is { lat0, lon0, pxPerDeg, width, height }: the centre in degrees,
// pixels per degree of latitude, and the canvas size in CSS pixels. x grows
// east, y grows south, the centre sits at (width / 2, height / 2).

export const EARTH_RADIUS_KM = 6371.0088;
/** The whole world fits a ~360 px canvas at the low end; ~9 px per km at the top. */
export const ZOOM_MIN_PX_PER_DEG = 0.5;
export const ZOOM_MAX_PX_PER_DEG = 1000;
/** The centre never goes past these, so the poles' stretch stays bounded. */
export const LAT_LIMIT = 85;
/** One point alone: about ±2° round it. */
const SINGLE_POINT_SPAN_DEG = 4;

const RAD = Math.PI / 180;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** A longitude in [-180, 180). */
export function wrapLon(lon) {
  const w = ((((lon + 180) % 360) + 360) % 360) - 180;
  return w === 180 ? -180 : w + 0;
}

const cosLat = lat0 => Math.max(0.05, Math.cos(clamp(lat0, -LAT_LIMIT, LAT_LIMIT) * RAD));

/** @returns {{ lat0: number, lon0: number, pxPerDeg: number, width: number, height: number }} */
export function makeView({ lat0 = 0, lon0 = 0, pxPerDeg = 2, width = 640, height = 360 } = {}) {
  return Object.freeze({
    lat0: clamp(lat0, -LAT_LIMIT, LAT_LIMIT),
    lon0: wrapLon(lon0),
    pxPerDeg: clamp(pxPerDeg, ZOOM_MIN_PX_PER_DEG, ZOOM_MAX_PX_PER_DEG),
    width,
    height,
  });
}

/** Degrees → canvas pixels; the longitude takes the short way from lon0. */
export function project(view, lat, lon) {
  const dLon = wrapLon(lon - view.lon0);
  return {
    x: view.width / 2 + dLon * cosLat(view.lat0) * view.pxPerDeg,
    y: view.height / 2 - (lat - view.lat0) * view.pxPerDeg,
  };
}

/** x of a longitude that is already unwrapped relative to lon0 (no wrap). */
export function projectX(view, dLon) {
  return view.width / 2 + dLon * cosLat(view.lat0) * view.pxPerDeg;
}

/** Canvas pixels → degrees (longitude in [-180, 180)). */
export function unproject(view, x, y) {
  return {
    lat: view.lat0 - (y - view.height / 2) / view.pxPerDeg,
    lon: wrapLon(view.lon0 + (x - view.width / 2) / (cosLat(view.lat0) * view.pxPerDeg)),
  };
}

/** The view zoomed by `factor` round the canvas point (x, y), clamped. */
export function zoomAt(view, factor, x = view.width / 2, y = view.height / 2) {
  const pxPerDeg = clamp(view.pxPerDeg * factor, ZOOM_MIN_PX_PER_DEG, ZOOM_MAX_PX_PER_DEG);
  if (pxPerDeg === view.pxPerDeg) return view;
  const under = unproject(view, x, y);
  // Keep `under` at (x, y): solve the centre from the new scale.
  const lat0 = clamp(under.lat + (y - view.height / 2) / pxPerDeg, -LAT_LIMIT, LAT_LIMIT);
  const lon0 = under.lon - (x - view.width / 2) / (cosLat(lat0) * pxPerDeg);
  return makeView({ ...view, lat0, lon0, pxPerDeg });
}

/** The view moved so the map slides by (-dx, -dy): positive dx looks east. */
export function panBy(view, dx, dy) {
  const lat0 = clamp(view.lat0 - dy / view.pxPerDeg, -LAT_LIMIT, LAT_LIMIT);
  const lon0 = view.lon0 + dx / (cosLat(view.lat0) * view.pxPerDeg);
  return makeView({ ...view, lat0, lon0 });
}

/**
 * The centre longitude and span of a set of longitudes, the short way round:
 * the span is 360° minus the largest gap between neighbours.
 */
function lonExtent(lons) {
  const sorted = lons.map(wrapLon).sort((a, b) => a - b);
  let gap = sorted[0] + 360 - sorted.at(-1);
  let start = sorted[0];
  for (let i = 1; i < sorted.length; i++) {
    const g = sorted[i] - sorted[i - 1];
    if (g > gap) {
      gap = g;
      start = sorted[i];
    }
  }
  const span = 360 - gap;
  return { centre: wrapLon(start + span / 2), span };
}

/**
 * A view showing every point with `margin` pixels to spare. No points: the
 * whole world. One point: a regional view round it.
 *
 * @param {{ lat: number, lon: number }[]} points
 * @param {{ width: number, height: number, margin?: number }} size
 */
export function fitBounds(points, { width, height, margin = 24 }) {
  const w = Math.max(1, width - 2 * margin);
  const h = Math.max(1, height - 2 * margin);
  if (!points.length) {
    return makeView({ lat0: 0, lon0: 0, pxPerDeg: Math.min(w / 360, h / 180), width, height });
  }
  let south = Infinity;
  let north = -Infinity;
  for (const p of points) {
    south = Math.min(south, p.lat);
    north = Math.max(north, p.lat);
  }
  const { centre, span } = lonExtent(points.map(p => p.lon));
  const lat0 = clamp((south + north) / 2, -LAT_LIMIT, LAT_LIMIT);
  const latSpan = Math.max(north - south, points.length === 1 ? SINGLE_POINT_SPAN_DEG : 1e-6);
  const lonSpan = Math.max(span * cosLat(lat0), points.length === 1 ? SINGLE_POINT_SPAN_DEG : 1e-6);
  return makeView({ lat0, lon0: centre, pxPerDeg: Math.min(w / lonSpan, h / latSpan), width, height });
}

/** Great-circle distance in km. */
export function haversineKm(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(s)));
}

/** The point `km` away from `from` on the initial bearing `bearingDeg`. */
export function destination(from, bearingDeg, km) {
  const d = km / EARTH_RADIUS_KM;
  const lat1 = from.lat * RAD;
  const b = bearingDeg * RAD;
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b));
  const lon2 = from.lon * RAD + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(lat1), Math.cos(d) - Math.sin(lat1) * Math.sin(lat2));
  return { lat: lat2 / RAD, lon: wrapLon(lon2 / RAD) };
}

/**
 * Range rings round `centre`: true distance circles (geodesic on a sphere),
 * closed, as [lat, lon] pairs.
 *
 * @returns {{ km: number, coords: number[][] }[]}
 */
export function rangeRings(centre, kms, { segments = 96 } = {}) {
  return kms.map(km => {
    const coords = [];
    for (let i = 0; i <= segments; i++) {
      const p = destination(centre, (360 * (i % segments)) / segments, km);
      coords.push([p.lat, p.lon]);
    }
    return { km, coords };
  });
}

const FIELD = 'ABCDEFGHIJKLMNOPQR';
const SUB = 'abcdefghijklmnopqrstuvwx';

/**
 * The 6-character Maidenhead locator of a position (the map's own copy:
 * @/functions/gridSquare is on no SDR chunk).
 */
export function locatorFromLatLon(lat, lon) {
  const y = clamp(lat, -90, 89.99999) + 90;
  const x = clamp(lon, -180, 179.99999) + 180;
  return (
    FIELD[Math.floor(x / 20)] + FIELD[Math.floor(y / 10)]
    + Math.floor((x % 20) / 2) + Math.floor(y % 10)
    + SUB[Math.floor(((x % 2) / 2) * 24)] + SUB[Math.floor((y % 1) * 24)]
  );
}
