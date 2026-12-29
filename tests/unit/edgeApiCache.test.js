import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { cachedApi } from '@/functions/edgeApiCache';
import { API_CACHE_KEYS } from '@/const/apiCacheKeys';

// A request that lands on a fresh isolate pays OpenNext's start-up (~140 ms
// locally against ~6 ms warm); /api/eibi, /api/dxc and /api/pota were 23 of
// the Worker's "exceeded CPU" errors in four days of November 2026 although
// their answers sit in caches.default. worker.ts now answers those hits itself.

function memoryCache(entries = {}) {
  const map = new Map(Object.entries(entries));
  return { match: vi.fn(async request => map.get(request.url)?.clone()), put: vi.fn() };
}
const get = (path, headers = {}) => new Request(`https://atsminiradio.com${path}`, { headers });
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=60' } });

let render;
beforeEach(() => { render = vi.fn(async () => new Response('from the app')); });

describe('cachedApi', () => {
  it('answers a cached route from the cache without starting the app', async () => {
    const cache = memoryCache({ [API_CACHE_KEYS.dxc]: json({ spots: [1] }) });
    const out = await cachedApi(get('/api/dxc'), render, { cache });
    expect(render).not.toHaveBeenCalled();
    expect(await out.json()).toEqual({ spots: [1] });
    expect(out.headers.get('cache-control')).toBe('public, max-age=60');
    // So scripts/verify-deploy.sh can tell this path from the app's.
    expect(out.headers.get('X-Edge-Cache')).toBe('HIT');
  });

  it('covers dxc, pota, solar, eibi and firmware-releases', async () => {
    const paths = { dxc: '/api/dxc', pota: '/api/pota', solar: '/api/solar', eibi: '/api/eibi', firmwareReleases: '/api/firmware-releases' };
    for (const [name, path] of Object.entries(paths)) {
      const cache = memoryCache({ [API_CACHE_KEYS[name]]: new Response(name) });
      const out = await cachedApi(get(path), render, { cache });
      expect(await out.text(), path).toBe(name);
    }
    expect(render).not.toHaveBeenCalled();
  });

  it('a miss goes to the app, which fills the cache as before', async () => {
    const out = await cachedApi(get('/api/pota'), render, { cache: memoryCache() });
    expect(render).toHaveBeenCalledTimes(1);
    expect(await out.text()).toBe('from the app');
  });

  it('leaves other paths, other methods and any query string to the app', async () => {
    const cache = memoryCache({ [API_CACHE_KEYS.dxc]: json({}) });
    for (const request of [get('/api/heard'), get('/api/weather?lat=1&lon=2'), get('/api/dxc?x=1'), new Request('https://atsminiradio.com/api/dxc', { method: 'POST' })]) {
      await cachedApi(request, render, { cache });
    }
    expect(render).toHaveBeenCalledTimes(4);
  });

  it('never serves a last-good copy itself: that stays the route\'s decision', async () => {
    const cache = memoryCache({ [`${API_CACHE_KEYS.dxc}/last-good`]: json({ spots: ['old'] }) });
    await cachedApi(get('/api/dxc'), render, { cache });
    expect(render).toHaveBeenCalledTimes(1);
  });

  it('keeps /api/eibi conditional: a matching If-None-Match gets a 304 with no body', async () => {
    const stored = new Response('x'.repeat(1000), { headers: { 'cache-control': 'public, max-age=3600', etag: '"abc"' } });
    const cache = memoryCache({ [API_CACHE_KEYS.eibi]: stored });
    const out = await cachedApi(get('/api/eibi', { 'if-none-match': 'W/"abc"' }), render, { cache });
    expect(out.status).toBe(304);
    expect(out.headers.get('etag')).toBe('"abc"');
    expect(await out.text()).toBe('');
  });

  it('a failing cache, or none, falls through to the app', async () => {
    const broken = { match: vi.fn(async () => { throw new Error('down'); }) };
    await cachedApi(get('/api/solar'), render, { cache: broken });
    await cachedApi(get('/api/solar'), render, { cache: null });
    expect(render).toHaveBeenCalledTimes(2);
  });
});

describe('the keys', () => {
  it('every route writes the key worker.ts reads', () => {
    const routes = { dxc: 'dxc', pota: 'pota', solar: 'solar', eibi: 'eibi', firmwareReleases: 'firmware-releases' };
    for (const [name, dir] of Object.entries(routes)) {
      const source = readFileSync(`src/app/api/${dir}/route.js`, 'utf8');
      expect(source, dir).toMatch(new RegExp(`API_CACHE_KEYS\\.${name}\\b`));
      expect(source, dir).not.toMatch(/'https:\/\/atsminiradio\.com\/__cache\//);
    }
  });

  it('worker.ts routes requests through it', () => {
    const worker = readFileSync('worker.ts', 'utf8');
    expect(worker).toMatch(/import \{ cachedApi \} from '\.\/src\/functions\/edgeApiCache\.js'/);
    expect(worker).toMatch(/cachedApi\(request,/);
  });
});
