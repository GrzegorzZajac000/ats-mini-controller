import { normalizeReleases } from '@/functions/githubReleases';
import { API_CACHE_KEYS } from '@/const/apiCacheKeys';
import { SITE_NAME } from '@/const/site';
import { getGearKv } from '@/functions/gearKv';

// force-dynamic (not ISR revalidate): same reasoning as src/app/api/solar/route.js —
// with the static-assets incremental cache enabled in open-next.config.ts
// (read-only, no revalidation), an ISR route would be frozen at the
// build-time snapshot. Freshness is handled by an explicit shared cache
// instead (below).
export const dynamic = 'force-dynamic';

// Shared across all clients via the Cloudflare Cache API — same shape as
// solar/route.js. GitHub rate-limits unauthenticated callers to 60
// requests/hour per IP, which a shared NAT would hit; one cache entry keyed
// on this URL restores a single-upstream-fetch-per-hour behaviour.
const CACHE_KEY = API_CACHE_KEYS.firmwareReleases;

// TWO keys, not one, and the second one is the whole point of the failure
// branches below. The handler only ever reaches `fetch` once the fresh entry
// has MISSED — i.e. once it is past its max-age and the cache has dropped it
// — so a failure branch that re-read CACHE_KEY would be asking the same
// question that just came back empty and could only ever miss again. (That
// is exactly what this route used to do; three comments claimed a
// last-good-copy behaviour that could not occur.) The long-lived copy is
// written under its own key on every success, with a TTL far longer than the
// fresh one, so it is still there when the fresh one is not.
// The number changes with the shape of the list: a copy from before the assets
// carried `sha256` (2026-12-22) would live on for a week, and the installer
// offers no one-press download without the checksum.
const LAST_GOOD_KEY = `${CACHE_KEY}/last-good-2`;

const FRESH_CACHE_CONTROL = 'public, max-age=3600, s-maxage=3600, stale-while-revalidate=86400';
// A week. This value is what gives the entry its TTL in the Cloudflare
// cache; it is never sent to a browser (see serveLastGood).
const LAST_GOOD_CACHE_CONTROL = 'public, max-age=604800';

const UPSTREAM_URL = 'https://api.github.com/repos/esp32-si4732/ats-mini/releases';

// caches.default is per data centre, so the last-good entry above exists only
// where a success happened; a data centre that had never reached GitHub had
// nothing to fall back on (150 502s in November 2026). KV is global, so a
// third copy lives there. While it is under an hour old it answers instead of
// GitHub (which refused half of these requests in December 2026: the limit is
// per IP and Workers share theirs); older, it is the fallback when GitHub
// failed and the local copy is missing. It shares the GEAR_SNAPSHOT namespace under its own key. Writes are
// at most one an hour: the Free plan allows 1000 KV writes a day per account.
const KV_KEY = 'firmware-releases/last-good';
const KV_WRITE_EVERY_MS = 60 * 60 * 1000;

async function readKvCopy(kv) {
  try {
    const stored = await kv?.get(KV_KEY, 'json');
    return Array.isArray(stored?.releases) ? stored : null;
  } catch {
    return null;
  }
}

async function storeKvCopy(kv, releases) {
  if (!kv) return;
  try {
    const stored = await readKvCopy(kv);
    if (stored && Date.now() - stored.savedAt < KV_WRITE_EVERY_MS) return;
    await kv.put(KV_KEY, JSON.stringify({ savedAt: Date.now(), releases }));
  } catch {
    /* a missed copy is not worth failing a good answer */
  }
}

/** The local last-good copy, else the KV one, as a last-good response; null if neither. */
async function lastGood(cache, lastGoodKey, kv) {
  if (cache) {
    const hit = await cache.match(lastGoodKey);
    if (hit) return serveLastGood(hit);
  }
  const stored = await readKvCopy(kv);
  return stored ? serveLastGood(Response.json(stored.releases)) : null;
}

/**
 * Hands a stale copy to the client with a SHORT Cache-Control. Serving the
 * stored week-long header would pin a stale body in that visitor's own
 * browser cache for a week — long after GitHub recovered, and unreachable
 * from here.
 */
function serveLastGood(hit) {
  const headers = new Headers(hit.headers);
  headers.set('Cache-Control', 'public, max-age=60');
  headers.set('X-Cache-Status', 'last-good');
  return new Response(hit.body, { status: 200, headers });
}

export async function GET() {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = cache ? new Request(CACHE_KEY) : null;
  const lastGoodKey = cache ? new Request(LAST_GOOD_KEY) : null;
  const kv = getGearKv();

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  // Another data centre asked GitHub within the hour: use its answer, for as
  // long as it stays fresh.
  const shared = await readKvCopy(kv);
  const freshForMs = shared ? KV_WRITE_EVERY_MS - (Date.now() - shared.savedAt) : 0;
  if (freshForMs >= 1000 && freshForMs <= KV_WRITE_EVERY_MS) {
    const seconds = Math.floor(freshForMs / 1000);
    const res = Response.json(shared.releases, {
      headers: { 'Cache-Control': `public, max-age=${seconds}, s-maxage=${seconds}` },
    });
    if (cache) await cache.put(cacheKey, res.clone());
    return res;
  }

  try {
    // A hung upstream would otherwise hold this request until the platform's
    // function timeout.
    const response = await fetch(UPSTREAM_URL, {
      headers: {
        // GitHub's API requires a User-Agent on every request.
        'User-Agent': SITE_NAME,
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // A non-OK response (e.g. GitHub's 403 when the shared Worker egress IP
      // has spent its unauthenticated rate limit) is exactly the failure this
      // route's cache exists to buffer against — serve the last good copy
      // rather than 502ing every visitor for up to an hour.
      const fallback = await lastGood(cache, lastGoodKey, kv);
      if (fallback) return fallback;
      return Response.json(
        { error: 'Failed to fetch firmware releases' },
        { status: 502 }
      );
    }

    const json = await response.json();
    const releases = normalizeReleases(json);

    const res = Response.json(releases, {
      headers: { 'Cache-Control': FRESH_CACHE_CONTROL },
    });
    if (cache) {
      await cache.put(cacheKey, res.clone());
      await cache.put(lastGoodKey, Response.json(releases, {
        headers: { 'Cache-Control': LAST_GOOD_CACHE_CONTROL },
      }));
    }
    await storeKvCopy(kv, releases);
    return res;
  } catch (err) {
    // Upstream failed — serve the last good copy if one is still around.
    const fallback = await lastGood(cache, lastGoodKey, kv);
    if (fallback) return fallback;
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError') {
      return Response.json(
        { error: 'Upstream timeout' },
        { status: 504 }
      );
    }
    return Response.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
