// Keeps rendered page HTML in the edge cache (caches.default), so most page
// views never reach OpenNext.
//
// Why: on the Free plan the Worker's CPU median was 12–17 ms per request and
// p90 ~95 ms (November 2026), and bursts of traffic ran into "exceeded CPU
// time" 503s. A third came from /<locale>/gear/<slug>, which is force-dynamic
// (prices from the KV snapshot) and rendered on every visit; most of the rest
// from prerendered pages, which OpenNext still serves at a cost (~50 ms locally
// against ~5 ms from this cache). Imported by worker.ts: relative imports only.
//
// Rules:
// - Only plain document requests for a locale page. RSC navigations and
//   prefetches carry router state that changes the payload, and a query string
//   may mean something else: those go to the app. The exceptions are queries
//   the server never reads, answered from the plain page's copy but never
//   stored: a shared frequency on the start page (?f=9420&mode=AM, read in
//   the browser by useShareConfig) and the fbclid Facebook appends to every
//   link. A popular post would else wake Next.js on each click. So do /recently-heard (a
//   live feed) and /dev.
// - The key carries the Worker version. HTML names the build's hashed chunks,
//   which are gone after a deploy, so a page cached by the previous version
//   must never be served. No version, no caching.
// - Gear articles live an hour (the cron refreshes prices every 6 h), the
//   rest a day (they change only with a deploy, which changes the key).
// - The 404 page of an unknown path is kept too, a day, under that path's own
//   key (its HTML carries the router payload naming that path, so one copy
//   for every unknown path would rewrite the address bar). Scanners walk
//   shared lists of made-up paths (/en/parseable-env-secret), and each one
//   rendered the 404 through OpenNext: "exceeded CPU" errors, December 2026.
//   Every 404 here is fixed by the build (unknown slug or path), and the key
//   changes with the deploy. Other errors are never kept.
// - Stored only if a 200 (or that 404) HTML page whose one possible cookie
//   is next-intl's `NEXT_LOCALE=<the path's locale>`: the same for every
//   visitor of that URL, so it is left out of the stored copy and added back
//   to every answer. Any other cookie keeps the page out.
// - The visitor's browser gets the app's own Cache-Control.

const LOCALES = ['en', 'pl', 'it', 'de'];
const PAGE = new RegExp(`^/(${LOCALES.join('|')})(?:/[a-z0-9-]+)*/?$`);
const LIVE = new RegExp(`^/(?:${LOCALES.join('|')})/(?:recently-heard|dev)(?:/|$)`);
const GEAR_ARTICLE = new RegExp(`^/(?:${LOCALES.join('|')})/gear/[a-z0-9-]+/?$`);
const ROUTER_HEADERS = ['rsc', 'next-router-prefetch', 'next-router-state-tree', 'next-router-segment-prefetch'];
const START_PAGE = new RegExp(`^/(?:${LOCALES.join('|')})/?$`);
const SHARED_CONFIG = new Set(['f', 'mode', 'bw', 'step', 'agc', 'vol']);
export const GEAR_TTL_SECONDS = 3600;
export const PAGE_TTL_SECONDS = 86400;
const BROWSER_CACHE_CONTROL = 'x-browser-cache-control';

// Every parameter is one only the browser reads.
function ignorableQuery(url) {
  const start = START_PAGE.test(url.pathname);
  return [...url.searchParams.keys()].every(name => name === 'fbclid' || (start && SHARED_CONFIG.has(name)));
}

/** True for a request this cache may answer. */
export function isCacheablePageRequest(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (!ignorableQuery(url)) return false;
  if (ROUTER_HEADERS.some(name => request.headers.has(name))) return false;
  return PAGE.test(url.pathname) && !LIVE.test(url.pathname);
}

const localeCookie = locale => `NEXT_LOCALE=${locale}; Path=/; SameSite=lax`;

function storable(response, locale) {
  const cookie = response.headers.get('set-cookie');
  return (response.status === 200 || response.status === 404)
    && (cookie === null || cookie === localeCookie(locale))
    && (response.headers.get('content-type') || '').startsWith('text/html');
}

function tagged(response, state, locale) {
  const headers = new Headers(response.headers);
  headers.set('set-cookie', localeCookie(locale));
  const browser = headers.get(BROWSER_CACHE_CONTROL);
  if (browser) headers.set('cache-control', browser);
  headers.delete(BROWSER_CACHE_CONTROL);
  headers.set('X-Edge-Cache', state);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * Answers `request` from `cache` when it can, else from `render()`, storing a
 * storable result under `version`. Never throws because of the cache.
 */
export async function cachedPage(request, ctx, render, { cache, version } = {}) {
  if (!cache || !version || !isCacheablePageRequest(request)) return render();
  const url = new URL(request.url);
  const locale = PAGE.exec(url.pathname)[1];
  const gear = GEAR_ARTICLE.test(url.pathname);
  const key = new Request(`${url.origin}${url.pathname}?__v=${encodeURIComponent(version)}`, { method: 'GET' });

  try {
    const hit = await cache.match(key);
    if (hit) return tagged(hit, 'HIT', locale);
  } catch {
    /* a broken cache is a miss */
  }

  const response = await render();
  // The copy every visitor gets is made from the plain address only.
  if (url.search || !storable(response, locale)) return response;

  const ttl = gear && response.status === 200 ? GEAR_TTL_SECONDS : PAGE_TTL_SECONDS;
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  headers.set(BROWSER_CACHE_CONTROL, response.headers.get('cache-control') || 'no-store');
  headers.set('cache-control', `public, s-maxage=${ttl}`);
  const [forCache, forVisitor] = response.body ? response.body.tee() : [null, null];
  const stored = new Response(forCache, { status: response.status, headers });
  ctx.waitUntil(Promise.resolve().then(() => cache.put(key, stored)).catch(() => {}));
  return tagged(new Response(forVisitor, { status: response.status, statusText: response.statusText, headers }), 'MISS', locale);
}
