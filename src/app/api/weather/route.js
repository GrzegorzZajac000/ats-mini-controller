import { CONTACT_EMAIL, SITE_URL } from '@/const/site';
import {
  MET_FORECAST_URL,
  createUpstreamBudget,
  normalizeForecast,
  parseCoords,
  ttlFromExpires,
} from '@/functions/metNorway';

// Current weather for the propagation panel, from MET Norway. See
// src/functions/metNorway.js for why this is a proxy and what MET's terms
// require of it.
//
// force-dynamic for the same reason as /api/solar: the static-assets
// incremental cache would otherwise freeze the build-time response.
export const dynamic = 'force-dynamic';

// MET blocks a missing or generic User-Agent; it asks for the application
// name plus a website or contact address.
const USER_AGENT = `atsminiradio.com (${SITE_URL}; ${CONTACT_EMAIL})`;

// Same two-key shape as /api/solar and /api/firmware-releases:
// the fresh entry lives until MET's Expires, the last-good copy
// much longer. Here the last-good copy has a second job — it carries the
// upstream Last-Modified, so an expired entry is revalidated with
// If-Modified-Since instead of downloaded again, as MET's terms ask.
const CACHE_PREFIX = 'https://atsminiradio.com/__cache/weather';
// Six hours: long enough to ride out an upstream outage, short enough that a
// "current" reading is never from yesterday.
const LAST_GOOD_TTL_S = 6 * 60 * 60;
const LAST_MODIFIED_HEADER = 'X-Upstream-Last-Modified';

// See UPSTREAM_PER_MINUTE in metNorway.js.
const upstreamBudget = createUpstreamBudget();

function json(data, maxAge, extraHeaders = {}) {
  return Response.json(data, {
    headers: { 'Cache-Control': `public, max-age=${maxAge}`, ...extraHeaders },
  });
}

function serveLastGood(data) {
  return json(data, 60, { 'X-Cache-Status': 'last-good' });
}

export async function GET(request) {
  // For this site's own panel, not a weather service for other pages.
  if (request.headers.get('sec-fetch-site') === 'cross-site') {
    return Response.json(
      { error: 'Forbidden' },
      { status: 403, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
  const { searchParams } = new URL(request.url);
  const coords = parseCoords(searchParams.get('lat'), searchParams.get('lon'));
  if (!coords) {
    return Response.json(
      { error: 'lat and lon are required' },
      { status: 400, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }

  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const freshKey = new Request(`${CACHE_PREFIX}/${coords.lat},${coords.lon}`);
  const lastGoodKey = new Request(`${CACHE_PREFIX}/${coords.lat},${coords.lon}/last-good`);

  if (cache) {
    const hit = await cache.match(freshKey);
    if (hit) return hit;
  }

  const lastGood = cache ? await cache.match(lastGoodKey) : null;
  const lastGoodData = lastGood ? await lastGood.json() : null;
  const lastModified = lastGood?.headers.get(LAST_MODIFIED_HEADER) ?? null;

  const store = async (data, upstream) => {
    const ttl = ttlFromExpires(upstream.headers.get('Expires'));
    const res = json(data, ttl);
    if (cache) {
      await cache.put(freshKey, res.clone());
      await cache.put(
        lastGoodKey,
        json(data, LAST_GOOD_TTL_S, {
          [LAST_MODIFIED_HEADER]: upstream.headers.get('Last-Modified') ?? lastModified ?? '',
        })
      );
    }
    return res;
  };

  if (!upstreamBudget.take()) {
    if (lastGoodData) return serveLastGood(lastGoodData);
    return Response.json(
      { error: 'Too many requests' },
      { status: 429, headers: { 'Cache-Control': 'private, no-store', 'Retry-After': '60' } }
    );
  }

  try {
    const url = `${MET_FORECAST_URL}?lat=${coords.lat}&lon=${coords.lon}`;
    const headers = { 'User-Agent': USER_AGENT, Accept: 'application/json' };
    if (lastModified && lastGoodData) headers['If-Modified-Since'] = lastModified;

    const upstream = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) });

    if (upstream.status === 304 && lastGoodData) return await store(lastGoodData, upstream);

    if (upstream.ok) {
      const data = normalizeForecast(await upstream.json());
      if (data) return await store(data, upstream);
    }

    if (lastGoodData) return serveLastGood(lastGoodData);
    return Response.json(
      { error: 'Failed to fetch weather' },
      { status: 502, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    if (lastGoodData) return serveLastGood(lastGoodData);
    const timeout = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    return Response.json(
      { error: timeout ? 'Upstream timeout' : 'Internal server error' },
      { status: timeout ? 504 : 500, headers: { 'Cache-Control': 'private, no-store' } }
    );
  }
}
