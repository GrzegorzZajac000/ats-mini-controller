import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cachedPage, isCacheablePageRequest } from '@/functions/edgePageCache';

// /<locale>/gear/<slug> is rendered on every request (it reads prices from KV)
// and was a third of the Worker's "exceeded CPU" errors in November 2026. The
// Worker now keeps the rendered HTML in caches.default for an hour.

function memoryCache() {
  const entries = new Map();
  return {
    entries,
    match: vi.fn(async request => entries.get(request.url)?.clone()),
    put: vi.fn(async (request, response) => { entries.set(request.url, response.clone()); }),
  };
}

const page = (body = '<html>gear</html>', init = {}) => new Response(body, {
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-cache, no-store, max-age=0, must-revalidate', ...init.headers },
  ...init,
});
const get = (path, headers = {}) => new Request(`https://atsminiradio.com${path}`, { headers });

let cache;
let waits;
const ctx = { waitUntil: p => waits.push(p) };
const settle = () => Promise.all(waits);
beforeEach(() => { cache = memoryCache(); waits = []; });

describe('queries only the browser reads', () => {
  it('a shared frequency on the start page and Facebook’s fbclid are answered from the plain copy', () => {
    for (const path of ['/pl?f=9420&mode=AM', '/en/?f=9420&mode=AM&bw=4.0k&step=5k&agc=0&vol=40', '/en?f=9420&fbclid=x', '/de/guides?fbclid=x']) {
      expect(isCacheablePageRequest(get(path)), path).toBe(true);
    }
    for (const path of ['/en?f=9420&x=1', '/en/guides?f=9420', '/en?probe=1']) expect(isCacheablePageRequest(get(path)), path).toBe(false);
  });

  it('never store: the shared copy is made from the plain address', async () => {
    const options = { cache, version: 'v1' };
    await cachedPage(get('/en?f=9420&mode=AM'), ctx, async () => page('<html>first</html>'), options);
    await settle();
    expect(cache.entries.size).toBe(0);
    await cachedPage(get('/en'), ctx, async () => page('<html>plain</html>'), options);
    await settle();
    const render = vi.fn();
    const hit = await cachedPage(get('/en?f=9420&mode=AM'), ctx, render, options);
    expect(render).not.toHaveBeenCalled();
    expect(hit.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(await hit.text()).toBe('<html>plain</html>');
  });
});

describe('isCacheablePageRequest', () => {
  it('takes plain document requests for a gear article in every locale', () => {
    for (const locale of ['en', 'pl', 'it', 'de']) expect(isCacheablePageRequest(get(`/${locale}/gear/antennas`))).toBe(true);
  });

  it('takes the prerendered content pages and locale roots too', () => {
    for (const path of ['/pl', '/en/', '/en/gear', '/en/guides/seek-stations', '/de/resources', '/it/terms-of-service', '/en/remote']) {
      expect(isCacheablePageRequest(get(path)), path).toBe(true);
    }
  });

  it('leaves live and dev pages, the API and other files to the app', () => {
    for (const path of ['/en/recently-heard', '/pl/recently-heard/', '/en/dev/ui-gallery', '/api/solar', '/sw.js', '/', '/_next/static/chunks/a.js', '/en/guides/a.b']) {
      expect(isCacheablePageRequest(get(path)), path).toBe(false);
    }
  });

  it('leaves everything else to the app', () => {
    expect(isCacheablePageRequest(get('/en/gear/antennas?x=1'))).toBe(false);
    expect(isCacheablePageRequest(get('/en/gear/antennas', { RSC: '1' }))).toBe(false);
    expect(isCacheablePageRequest(get('/en/gear/antennas', { 'Next-Router-Prefetch': '1' }))).toBe(false);
    expect(isCacheablePageRequest(get('/en/gear/antennas', { 'Next-Router-State-Tree': '%5B%5D' }))).toBe(false);
    expect(isCacheablePageRequest(new Request('https://atsminiradio.com/en/gear/antennas', { method: 'POST' }))).toBe(false);
    expect(isCacheablePageRequest(get('/xx/gear/antennas'))).toBe(false);
  });
});

// What a workerd Response carrying Set-Cookie looks like here: Node's Response
// drops that header (forbidden for script-made responses), workerd keeps it.
const withCookie = (cookie, body = '<html>gear</html>') => ({
  status: 200, statusText: 'OK',
  body: new Response(body).body,
  headers: new Headers({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store', 'set-cookie': cookie }),
});

describe('cachedPage', () => {
  it("the app's own locale cookie (the same for everyone on that path) is kept out of the store and given back on every answer", async () => {
    const render = vi.fn(async () => withCookie('NEXT_LOCALE=pl; Path=/; SameSite=lax'));
    const first = await cachedPage(get('/pl/gear/antennas'), ctx, render, { cache, version: 'v1' });
    await settle();
    const second = await cachedPage(get('/pl/gear/antennas'), ctx, render, { cache, version: 'v1' });
    expect(render).toHaveBeenCalledTimes(1);
    expect([...cache.entries.values()][0].headers.has('set-cookie')).toBe(false);
    for (const out of [first, second]) expect(out.headers.get('set-cookie')).toBe('NEXT_LOCALE=pl; Path=/; SameSite=lax');
    expect(second.headers.get('X-Edge-Cache')).toBe('HIT');
  });

  it('any other cookie, or a locale cookie that does not match the path, keeps the page out of the cache', async () => {
    for (const cookie of ['session=abc; Path=/', 'NEXT_LOCALE=de; Path=/; SameSite=lax']) {
      await cachedPage(get('/pl/gear/antennas'), ctx, async () => withCookie(cookie), { cache, version: 'v1' });
    }
    await settle();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('renders once, then serves the stored copy with the browser headers the app chose', async () => {
    const render = vi.fn(async () => page());
    const first = await cachedPage(get('/en/gear/antennas'), ctx, render, { cache, version: 'v1' });
    await settle();
    const second = await cachedPage(get('/en/gear/antennas'), ctx, render, { cache, version: 'v1' });
    expect(render).toHaveBeenCalledTimes(1);
    expect(first.headers.get('X-Edge-Cache')).toBe('MISS');
    expect(second.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(await second.text()).toBe('<html>gear</html>');
    // The visitor's browser must not keep a price: same header as a fresh render.
    expect(second.headers.get('cache-control')).toBe(first.headers.get('cache-control'));
    expect(second.headers.get('cache-control')).toMatch(/no-store/);
  });

  it('stores a gear article for an hour (prices) and other pages for a day', async () => {
    await cachedPage(get('/pl/gear/antennas'), ctx, async () => page(), { cache, version: 'v1' });
    await cachedPage(get('/pl/guides/seek-stations'), ctx, async () => page(), { cache, version: 'v1' });
    await settle();
    const ttl = path => [...cache.entries].find(([key]) => key.includes(path))[1].headers.get('cache-control');
    expect(ttl('/gear/antennas')).toBe('public, s-maxage=3600');
    expect(ttl('/guides/seek-stations')).toBe('public, s-maxage=86400');
  });

  it('a new deployment never gets the previous one\'s HTML (its chunks are gone)', async () => {
    const render = vi.fn(async () => page());
    await cachedPage(get('/en/guides/seek-stations'), ctx, render, { cache, version: 'old' });
    await settle();
    const out = await cachedPage(get('/en/guides/seek-stations'), ctx, render, { cache, version: 'new' });
    expect(render).toHaveBeenCalledTimes(2);
    expect(out.headers.get('X-Edge-Cache')).toBe('MISS');
  });

  it('without a version it does not cache at all', async () => {
    const render = vi.fn(async () => page());
    await cachedPage(get('/en/guides/seek-stations'), ctx, render, { cache, version: '' });
    await settle();
    expect(cache.match).not.toHaveBeenCalled();
    expect(cache.put).not.toHaveBeenCalled();
  });

  // Scanners walk shared lists of made-up paths (/en/parseable-env-secret):
  // every one rendered the 404 page through OpenNext, among the Worker's
  // "exceeded CPU" errors of December 2026. The 404 of an unknown path is the
  // same for everyone, so it is kept like a page (its own URL's key: the
  // HTML's router payload names that path).
  it('keeps the 404 page of an unknown path for a day, still a 404', async () => {
    const render = vi.fn(async () => page('<html>not found</html>', { status: 404 }));
    const first = await cachedPage(get('/en/parseable-env-secret'), ctx, render, { cache, version: 'v1' });
    await settle();
    const second = await cachedPage(get('/en/parseable-env-secret'), ctx, render, { cache, version: 'v1' });
    expect(render).toHaveBeenCalledTimes(1);
    for (const out of [first, second]) expect(out.status).toBe(404);
    expect(second.headers.get('X-Edge-Cache')).toBe('HIT');
    expect(await second.text()).toBe('<html>not found</html>');
    expect([...cache.entries.values()][0].headers.get('cache-control')).toBe('public, s-maxage=86400');
    // Another path is its own entry.
    await cachedPage(get('/en/other-secret'), ctx, render, { cache, version: 'v1' });
    expect(render).toHaveBeenCalledTimes(2);
  });

  it('never stores another error, a response setting a cookie, or a non-HTML body', async () => {
    const cases = [
      page('broken', { status: 500 }),
      page('busy', { status: 503 }),
      withCookie('tracking=1; Path=/'),
      new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    ];
    for (const response of cases) {
      const out = await cachedPage(get('/en/gear/antennas'), ctx, async () => response, { cache, version: 'v1' });
      expect(out.status).toBe(response.status);
    }
    await settle();
    expect(cache.put).not.toHaveBeenCalled();
  });

  it('a request it does not take goes straight to the app, with no cache lookup', async () => {
    const render = vi.fn(async () => page());
    await cachedPage(get('/en/gear/antennas', { RSC: '1' }), ctx, render, { cache, version: 'v1' });
    expect(render).toHaveBeenCalledTimes(1);
    expect(cache.match).not.toHaveBeenCalled();
  });

  it('a failing cache never breaks the page', async () => {
    const broken = { match: vi.fn(async () => { throw new Error('down'); }), put: vi.fn(async () => { throw new Error('down'); }) };
    const out = await cachedPage(get('/en/gear/antennas'), ctx, async () => page(), { cache: broken, version: 'v1' });
    await settle();
    expect(out.status).toBe(200);
    expect(await out.text()).toBe('<html>gear</html>');
  });

  it('without a cache (local dev) it only renders', async () => {
    const out = await cachedPage(get('/en/gear/antennas'), ctx, async () => page(), { cache: null, version: 'v1' });
    expect(out.status).toBe(200);
  });
});
