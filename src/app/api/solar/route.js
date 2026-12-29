import { API_CACHE_KEYS } from '@/const/apiCacheKeys';

// force-dynamic (not ISR revalidate): with the static-assets incremental cache
// enabled in open-next.config.ts (read-only, no revalidation), an ISR route would
// be frozen at the build-time snapshot. Freshness is handled by an explicit
// shared cache instead (below).
export const dynamic = 'force-dynamic';

// Shared across all clients via the Cloudflare Cache API. Without it, force-dynamic
// means one upstream fetch PER client with the panel open every 15 min (the old
// ISR "1 fetch/15 min for everyone" is gone on Workers, and the Cache-Control
// header only caches in each browser). One entry keyed on this URL restores the
// single-upstream-fetch behaviour.
const CACHE_KEY = API_CACHE_KEYS.solar;

// TWO keys, not one — identical reasoning to firmware-releases/route.js, which
// is now the only other route with this shape. The handler reaches `fetch`
// only once the fresh entry has MISSED, so a failure branch re-reading
// CACHE_KEY is asking a question that just came back empty and can only miss
// again. hamqsl.com is a hobbyist server and does go down; the long-lived copy
// under its own key is what actually makes "serve the last good copy" true.
const LAST_GOOD_KEY = `${CACHE_KEY}/last-good`;

const FRESH_CACHE_CONTROL = 'public, max-age=900, s-maxage=900, stale-while-revalidate=1800';
// A day: long enough to cover an outage at a one-person upstream, short enough
// that nobody is shown propagation numbers from last week. This value is what
// gives the entry its TTL in the Cloudflare cache; it never reaches a browser
// (see serveLastGood).
const LAST_GOOD_CACHE_CONTROL = 'public, max-age=86400';

/**
 * Hands a stale copy to the client with a SHORT Cache-Control. Serving the
 * stored day-long header would pin stale solar numbers in that visitor's own
 * browser cache for a day — long after hamqsl.com came back, and unreachable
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

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  try {
    // A hung upstream would otherwise hold this request until the platform's
    // function timeout.
    const response = await fetch('https://www.hamqsl.com/solarxml.php', {
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // Was a bare 502 before: a 5xx from hamqsl.com is just as much an
      // upstream outage as a thrown fetch, and the copy that answers it is
      // the same one. Matches firmware-releases/route.js.
      if (cache) {
        const lastGood = await cache.match(lastGoodKey);
        if (lastGood) return serveLastGood(lastGood);
      }
      return Response.json(
        { error: 'Failed to fetch solar data' },
        { status: 502 }
      );
    }

    const xml = await response.text();
    const data = parseSolarXml(xml);

    const res = Response.json(data, {
      headers: { 'Cache-Control': FRESH_CACHE_CONTROL },
    });
    if (cache) {
      await cache.put(cacheKey, res.clone());
      await cache.put(lastGoodKey, Response.json(data, {
        headers: { 'Cache-Control': LAST_GOOD_CACHE_CONTROL },
      }));
    }
    return res;
  } catch (err) {
    // Upstream failed — serve the last good copy if one is still around.
    if (cache) {
      const lastGood = await cache.match(lastGoodKey);
      if (lastGood) return serveLastGood(lastGood);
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

function parseSolarXml(xml) {
  const getValue = (tag) => {
    const match = xml.match(new RegExp(`<${tag}[^>]*>([^<]*)</${tag}>`));
    return match ? match[1].trim() : null;
  };

  const bands = [];
  const bandRegex = /<band name="([^"]+)" time="([^"]+)">([^<]+)<\/band>/g;
  let m;
  while ((m = bandRegex.exec(xml))) {
    bands.push({ name: m[1], time: m[2], condition: m[3] });
  }

  const vhf = [];
  const vhfRegex =
    /<phenomenon name="([^"]+)" location="([^"]+)">([^<]+)<\/phenomenon>/g;
  while ((m = vhfRegex.exec(xml))) {
    vhf.push({ name: m[1], location: m[2], condition: m[3] });
  }

  return {
    updated: getValue('updated'),
    solarFlux: getValue('solarflux'),
    aIndex: getValue('aindex'),
    kIndex: getValue('kindex'),
    xray: getValue('xray'),
    sunspots: getValue('sunspots'),
    heliumLine: getValue('heliumline'),
    protonFlux: getValue('protonflux'),
    // 'electonflux' (missing 'r') is a genuine typo in the hamqsl XML —
    // do NOT "fix" the tag name or the value stops parsing.
    electronFlux: getValue('electonflux'),
    aurora: getValue('aurora'),
    solarWind: getValue('solarwind'),
    magneticField: getValue('magneticfield'),
    geomagField: getValue('geomagfield'),
    signalNoise: getValue('signalnoise'),
    muf: getValue('muf'),
    bandConditions: bands,
    vhfConditions: vhf,
  };
}
