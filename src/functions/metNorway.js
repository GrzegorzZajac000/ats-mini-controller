// MET Norway Locationforecast 2.0 — the weather widget's data source.
//
// Replaced Open-Meteo, whose free API is licensed for non-commercial use only
// (this site carries affiliate links). MET Norway's data is CC BY 4.0 / NLOD
// and free for commercial use, on terms that shape this module and
// src/app/api/weather/route.js:
//   - identify the app in User-Agent (a browser cannot, so calls go through
//     our Worker, which also keeps visitors' IP addresses out of MET's logs);
//   - no more than 4 decimals in coordinates (we send 2, ~1 km);
//   - do not re-request before the upstream `Expires`, revalidate with
//     If-Modified-Since.
// https://api.met.no/doc/TermsOfService
//
// Pure and dependency-free so scripts/test-integrations.mjs can load it under
// plain Node.

export const MET_FORECAST_URL = 'https://api.met.no/weatherapi/locationforecast/2.0/compact';

// Rounding is also a privacy measure: the coordinates end up in a cache key
// and in request logs, and two decimals is the precision the browser's own
// location detection is already rounded to (src/hooks/useGeolocation.js).
export const COORD_DECIMALS = 2;

// Cache bounds for a forecast, in seconds. MET currently sets Expires about
// 30 minutes out; the floor stops a missing or past Expires from turning into
// a request per visitor, the ceiling stops a far-future one pinning a stale
// forecast.
export const MIN_TTL_S = 60;
export const MAX_TTL_S = 3600;
const DEFAULT_TTL_S = 1800;

// How many upstream requests one Worker instance may start per minute. Every
// new pair of coordinates is a request to MET in this site's name, and anyone
// can ask for any pair, so without a ceiling a script could send MET a flood
// that MET would answer by blocking the site. An instance serves many visitors,
// who mostly ask for places already cached; 30 new places a minute is far above
// that. It is per instance, not global: a per-address limit belongs at the edge.
export const UPSTREAM_PER_MINUTE = 30;

/** A fixed one-minute window: `take()` is true while the minute has room. */
export function createUpstreamBudget({ perMinute = UPSTREAM_PER_MINUTE } = {}) {
  let windowStart = -Infinity;
  let used = 0;
  return {
    take(now = Date.now()) {
      if (now - windowStart >= 60_000) {
        windowStart = now;
        used = 0;
      }
      if (used >= perMinute) return false;
      used += 1;
      return true;
    },
  };
}

export function roundCoord(value) {
  const factor = 10 ** COORD_DECIMALS;
  return Math.round(value * factor) / factor;
}

/** Parses `lat`/`lon` query values; null when either is missing or out of range. */
export function parseCoords(latRaw, lonRaw) {
  if (latRaw == null || lonRaw == null || latRaw === '' || lonRaw === '') return null;
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  // roundCoord(-0.001) is -0; normalise so the cache key has one spelling.
  return { lat: roundCoord(lat) + 0, lon: roundCoord(lon) + 0 };
}

/**
 * Apparent ("feels like") temperature, in °C, rounded to 0.1.
 *
 * MET Norway does not publish one, so it is computed with the Australian
 * Bureau of Meteorology formula (Steadman's apparent temperature without the
 * radiation term): AT = Ta + 0.33·e − 0.70·ws − 4.00, with e the water vapour
 * pressure in hPa and ws the wind speed in m/s. One continuous formula, so no
 * jumps at the thresholds wind chill and heat index switch at. The widget
 * credits it as calculated (CC BY 4.0 asks for changes to be indicated).
 */
export function apparentTemperature(tempC, humidityPct, windMs) {
  if (![tempC, humidityPct, windMs].every(Number.isFinite)) return null;
  const e = (humidityPct / 100) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
  return Math.round((tempC + 0.33 * e - 0.7 * windMs - 4) * 10) / 10;
}

const round1 = (value) => (Number.isFinite(value) ? Math.round(value * 10) / 10 : null);

/**
 * Reduces a Locationforecast `compact` document to the widget's fields.
 * Returns null when the document has no usable current step.
 *
 * `pressure` is sea-level pressure (MET publishes no station pressure) — the
 * figure weather reports quote. `windSpeed` is converted from m/s to km/h,
 * the unit the widget has always shown.
 */
export function normalizeForecast(doc) {
  const step = doc?.properties?.timeseries?.[0];
  const details = step?.data?.instant?.details;
  if (!details || !Number.isFinite(details.air_temperature)) return null;
  const windMs = details.wind_speed;
  return {
    time: step.time ?? null,
    temperature: round1(details.air_temperature),
    feelsLike: apparentTemperature(details.air_temperature, details.relative_humidity, windMs),
    humidity: round1(details.relative_humidity),
    pressure: round1(details.air_pressure_at_sea_level),
    windSpeed: Number.isFinite(windMs) ? round1(windMs * 3.6) : null,
    cloudCover: round1(details.cloud_area_fraction),
  };
}

/** Seconds from `now` until an HTTP `Expires` date, clamped to the TTL bounds. */
export function ttlFromExpires(expiresHeader, now = Date.now()) {
  const expires = Date.parse(expiresHeader ?? '');
  if (!Number.isFinite(expires)) return DEFAULT_TTL_S;
  const seconds = Math.round((expires - now) / 1000);
  return Math.min(MAX_TTL_S, Math.max(MIN_TTL_S, seconds));
}
