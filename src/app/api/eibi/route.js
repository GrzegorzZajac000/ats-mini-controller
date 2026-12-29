import { API_CACHE_KEYS } from '@/const/apiCacheKeys';
import { conditionalResponse } from '@/functions/conditionalResponse';

export const runtime = 'nodejs';

// force-dynamic (not ISR revalidate): with the static-assets incremental cache
// enabled in open-next.config.ts (read-only, no revalidation), an ISR route
// would be frozen at the build-time snapshot. Freshness is handled by the
// explicit shared cache below.
export const dynamic = 'force-dynamic';

// Plain HTTP on purpose: eibispace.de is served over HTTP only and does not
// answer on HTTPS, so this proxy always fetches the upstream over cleartext HTTP.
// (Re-check periodically whether the upstream gains a working HTTPS endpoint.)
const UPSTREAM = 'http://eibispace.de/dx/eibi.txt';

// Shared across all clients via the Cloudflare Cache API, for the same reason
// /api/solar has one — except the stakes here are much higher: the payload is
// ~600 kB, this was the only /api route without the layer, and robots.js
// deliberately allows crawlers onto it (openapi.json and llms.txt advertise it).
// Without a shared entry every crawler pass re-fetched the whole file from the
// upstream and re-served it from the Worker.
const CACHE_KEY = API_CACHE_KEYS.eibi;
// The last good copy, kept a week under its own key and read only when the
// upstream fails after the fresh entry expired (same shape as /api/solar).
const LAST_GOOD_KEY = `${CACHE_KEY}/last-good`;
const LAST_GOOD_TTL_S = 604_800;

// EiBi publishes per season and edits between releases, so the file changes at
// most a few times a week. 6 h at the edge, 1 h in the browser.
const EDGE_TTL_S = 21_600;
const BROWSER_TTL_S = 3_600;

// 304 handling (conditionalResponse): only reached once we have a full copy
// to compare against — we never forward the client's validators upstream,
// because a 304 from the upstream would leave the shared cache with nothing to
// store. worker.ts answers cache hits with the same function.
const respond = conditionalResponse;

// The stored week-long header would pin a stale schedule in the reader's own
// browser; a minute is enough until the upstream is back.
async function lastGood(cache, req) {
  if (!cache) return null;
  const hit = await cache.match(new Request(LAST_GOOD_KEY));
  if (!hit) return null;
  const headers = new Headers(hit.headers);
  headers.set('Cache-Control', 'public, max-age=60');
  headers.set('X-Cache-Status', 'last-good');
  return respond(req, new Response(hit.body, { status: 200, headers }));
}

export async function GET(req) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = cache ? new Request(CACHE_KEY) : null;

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return respond(req, hit);
  }

  let res;
  try {
    res = await fetch(UPSTREAM, {
      cache: 'no-store',
      // A hung upstream would otherwise hold this request until the
      // platform's function timeout.
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    const fallback = await lastGood(cache, req);
    if (fallback) return fallback;
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      return Response.json({ error: 'upstream timeout' }, { status: 504 });
    }
    return Response.json({ error: 'upstream unreachable' }, { status: 502 });
  }

  if (!res.ok) {
    const fallback = await lastGood(cache, req);
    if (fallback) return fallback;
    return Response.json({ error: `upstream ${res.status}` }, { status: 502 });
  }

  // Upstream serves ISO-8859-1 with no charset header; Node defaults to UTF-8
  // which mangles accented station names. Decode the bytes ourselves.
  const buf = await res.arrayBuffer();
  const text = new TextDecoder('iso-8859-1').decode(buf);

  const headers = new Headers({
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': `public, max-age=${BROWSER_TTL_S}, s-maxage=${EDGE_TTL_S}, stale-while-revalidate=86400`,
  });
  const lastMod = res.headers.get('last-modified');
  const etag = res.headers.get('etag');
  if (lastMod) headers.set('Last-Modified', lastMod);
  if (etag) headers.set('ETag', etag);

  const fresh = new Response(text, { status: 200, headers });
  if (cache) {
    await cache.put(cacheKey, fresh.clone());
    const kept = new Headers(headers);
    kept.set('Cache-Control', `public, max-age=${LAST_GOOD_TTL_S}`);
    await cache.put(new Request(LAST_GOOD_KEY), new Response(text, { status: 200, headers: kept }));
  }
  return respond(req, fresh);
}
