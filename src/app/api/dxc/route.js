import { API_CACHE_KEYS } from '@/const/apiCacheKeys';

// force-dynamic (not ISR revalidate): with the static-assets incremental cache
// enabled in open-next.config.ts (read-only, no revalidation), an ISR route would
// be frozen at the build-time snapshot. Freshness is handled by an explicit
// shared cache instead (below).
export const dynamic = 'force-dynamic';

// HamQTH asks for a 10 s polling floor; the shared Cloudflare Cache API entry
// keeps us at one upstream request per minute for all visitors combined, and
// serves the last good copy when the one-man hobby server is down.
const CACHE_KEY = API_CACHE_KEYS.dxc;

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

// ATS Mini receives 150 kHz – 30 MHz; drop VHF/UHF spots server-side.
const MAX_FREQ_KHZ = 30_000;

// Mode is not a feed column — infer it from the free-text comment when possible.
const COMMENT_MODE = /\b(FT8|FT4|CW|SSB|USB|LSB|RTTY|PSK\d*|JS8|SSTV|AM|FM)\b/i;

export async function GET() {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = cache ? new Request(CACHE_KEY) : null;
  const lastGoodKey = cache ? new Request(LAST_GOOD_KEY) : null;

  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  try {
    const response = await fetch('https://www.hamqth.com/dxc_csv.php?limit=100', {
      signal: AbortSignal.timeout(10_000),
    });

    if (!response.ok) {
      // Transient upstream 5xx — prefer the last good copy over failing hard.
      if (cache) {
        const stale = await cache.match(lastGoodKey);
        if (stale) return serveLastGood(stale);
      }
      return Response.json(
        { error: 'Failed to fetch DX cluster spots' },
        { status: 502 }
      );
    }

    const text = await response.text();
    const spots = parseDxcCsv(text);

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

// Caret-separated, no header row, one spot per line:
// Spotter^FreqkHz^DXCall^Comment^"HHMM YYYY-MM-DD"^LoTW^eQSL^Continent^Band^Country^ADIF-ID
function parseDxcCsv(text) {
  const spots = [];
  for (const line of text.split('\n')) {
    const parts = line.split('^');
    if (parts.length < 11) continue;
    const freqKHz = parseFloat(parts[1]);
    if (!Number.isFinite(freqKHz) || freqKHz <= 0 || freqKHz > MAX_FREQ_KHZ) continue;

    // "1412 2026-07-20" → "2026-07-20T14:12:00Z"
    let time = null;
    const tm = parts[4].match(/^(\d{2})(\d{2}) (\d{4}-\d{2}-\d{2})$/);
    if (tm) time = `${tm[3]}T${tm[1]}:${tm[2]}:00Z`;

    const comment = parts[3].trim();
    const modeMatch = comment.match(COMMENT_MODE);

    spots.push({
      spotter: parts[0].trim(),
      freqKHz,
      freqHz: Math.round(freqKHz * 1000),
      dx: parts[2].trim(),
      comment,
      mode: modeMatch ? modeMatch[1].toUpperCase() : '',
      time,
      continent: parts[7].trim(),
      band: parts[8].trim(),
      country: parts[9].trim(),
      dxcc: parseInt(parts[10], 10) || null,
    });
  }
  return spots;
}
