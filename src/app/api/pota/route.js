import { API_CACHE_KEYS } from '@/const/apiCacheKeys';

// force-dynamic (not ISR revalidate): with the static-assets incremental cache
// enabled in open-next.config.ts (read-only, no revalidation), an ISR route would
// be frozen at the build-time snapshot. Freshness is handled by an explicit
// shared cache instead (below).
export const dynamic = 'force-dynamic';

// Shared across all clients via the Cloudflare Cache API: N visitors with the
// Spots tab open produce one upstream request per minute, and the last good
// copy is served when the (undocumented, no-SLA) POTA API is down.
const CACHE_KEY = API_CACHE_KEYS.pota;

// The last good copy lives under its own long-lived key: the failure branches
// below run only after the fresh entry has expired, so re-reading CACHE_KEY
// there could never find anything (it used to, and slow upstreams became
// 504s). Same two-entry shape as /api/solar.
const LAST_GOOD_KEY = `${CACHE_KEY}/last-good`;
const LAST_GOOD_CACHE_CONTROL = 'public, max-age=86400';

// A stale copy goes to the browser with a short lifetime, not the stored day.
function serveLastGood(hit) {
  const headers = new Headers(hit.headers);
  headers.set('Cache-Control', 'public, max-age=60');
  headers.set('X-Cache-Status', 'last-good');
  return new Response(hit.body, { status: 200, headers });
}

// ATS Mini receives 150 kHz – 30 MHz; drop VHF/UHF activations server-side so
// the payload stays small.
const MAX_FREQ_KHZ = 30_000;

export async function GET() {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = cache ? new Request(CACHE_KEY) : null;
  const lastGoodKey = cache ? new Request(LAST_GOOD_KEY) : null;

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  try {
    const response = await fetch('https://api.pota.app/spot/activator', {
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // Transient upstream 5xx — prefer the last good copy over failing hard.
      if (cache) {
        const stale = await cache.match(lastGoodKey);
        if (stale) return serveLastGood(stale);
      }
      return Response.json(
        { error: 'Failed to fetch POTA spots' },
        { status: 502 }
      );
    }

    const raw = await response.json();
    const spots = parsePotaSpots(raw);

    const res = Response.json({ spots }, {
      headers: {
        'Cache-Control': 'public, max-age=60, s-maxage=60, stale-while-revalidate=300',
      },
    });
    if (cache) {
      await cache.put(cacheKey, res.clone());
      await cache.put(lastGoodKey, Response.json({ spots }, {
        headers: { 'Cache-Control': LAST_GOOD_CACHE_CONTROL },
      }));
    }
    return res;
  } catch (err) {
    // Upstream failed — serve the last cached copy if one is still around.
    if (cache) {
      const stale = await cache.match(lastGoodKey);
      if (stale) return serveLastGood(stale);
    }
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

function parsePotaSpots(raw) {
  if (!Array.isArray(raw)) return [];
  const spots = [];
  for (const s of raw) {
    // `frequency` is a string in kHz.
    const freqKHz = parseFloat(s?.frequency);
    if (!Number.isFinite(freqKHz) || freqKHz <= 0 || freqKHz > MAX_FREQ_KHZ) continue;
    spots.push({
      spotId: s.spotId,
      activator: s.activator || '',
      freqKHz,
      freqHz: Math.round(freqKHz * 1000),
      mode: (s.mode || '').toUpperCase(),
      reference: s.reference || '',
      // `name` is the park name; the separate `parkName` field is often null.
      park: s.name || '',
      locationDesc: s.locationDesc || '',
      latitude: typeof s.latitude === 'number' ? s.latitude : null,
      longitude: typeof s.longitude === 'number' ? s.longitude : null,
      // UTC ISO 8601 WITHOUT the Z suffix — the client appends it.
      spotTime: s.spotTime || null,
      spotter: s.spotter || '',
      count: s.count ?? null,
    });
  }
  // Newest first.
  spots.sort((a, b) => (b.spotTime || '').localeCompare(a.spotTime || ''));
  return spots;
}
