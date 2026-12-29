import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The route's fallback when GitHub fails. Its last good copy used to live only
// in caches.default, which Cloudflare keeps per data centre: a data centre that
// had never seen a success had nothing to fall back on, and production saw 150
// 502s in November 2026. A second copy now lives in KV, which is global.

const kv = { store: new Map(), get: vi.fn(), put: vi.fn() };
vi.mock('@/functions/gearKv', () => ({ getGearKv: () => kv.binding }));

const RELEASES = [{ tag_name: 'v2.48', name: '2.48', published_at: '2026-11-30T08:32:08Z', html_url: 'https://github.com/esp32-si4732/ats-mini/releases/tag/v2.48', assets: [], prerelease: false, draft: false }];

function memoryCache() {
  const entries = new Map();
  return {
    entries,
    match: vi.fn(async request => entries.get(request.url)?.clone()),
    put: vi.fn(async (request, response) => { entries.set(request.url, response.clone()); }),
  };
}

let cache;
let fetchMock;
let GET;
beforeEach(async () => {
  vi.resetModules();
  kv.store = new Map();
  kv.binding = kv;
  kv.get = vi.fn(async (key, type) => {
    const value = kv.store.get(key);
    return value == null ? null : type === 'json' ? JSON.parse(value) : value;
  });
  kv.put = vi.fn(async (key, value) => { kv.store.set(key, value); });
  cache = memoryCache();
  vi.stubGlobal('caches', { default: cache });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  ({ GET } = await import('@/app/api/firmware-releases/route'));
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

const ok = () => new Response(JSON.stringify(RELEASES), { status: 200, headers: { 'content-type': 'application/json' } });
const refused = () => new Response('rate limited', { status: 403 });
const kvCopy = () => [...kv.store.values()].map(v => JSON.parse(v));

describe('a success', () => {
  it('stores a copy in KV when there is none', async () => {
    fetchMock.mockResolvedValueOnce(ok());
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body[0].version).toBe('2.48');
    expect(kv.put).toHaveBeenCalledTimes(1);
    expect(kvCopy()[0].releases).toEqual(body);
  });

  it('does not rewrite a KV copy younger than an hour (the Free plan allows 1000 writes a day)', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-11-30T12:00:00Z'), toFake: ['Date'] });
    fetchMock.mockImplementation(async () => ok());
    await GET();
    cache.entries.clear();
    vi.setSystemTime(Date.parse('2026-11-30T12:59:00Z'));
    await GET();
    expect(kv.put).toHaveBeenCalledTimes(1);
    cache.entries.clear();
    vi.setSystemTime(Date.parse('2026-11-30T13:01:00Z'));
    await GET();
    expect(kv.put).toHaveBeenCalledTimes(2);
  });

  it('still answers when KV fails', async () => {
    kv.put = vi.fn(async () => { throw new Error('KV down'); });
    fetchMock.mockResolvedValueOnce(ok());
    expect((await GET()).status).toBe(200);
  });
});

describe('a copy another data centre fetched within the hour', () => {
  it('answers without asking GitHub, only for as long as it stays fresh', async () => {
    vi.useFakeTimers({ now: Date.parse('2026-12-21T12:00:00Z'), toFake: ['Date'] });
    fetchMock.mockImplementation(async () => ok());
    const first = await (await GET()).json();
    cache.entries.clear();
    vi.setSystemTime(Date.parse('2026-12-21T12:40:00Z'));
    const res = await GET();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await res.json()).toEqual(first);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=1200, s-maxage=1200');
    expect(cache.entries.size).toBeGreaterThan(0);
    cache.entries.clear();
    vi.setSystemTime(Date.parse('2026-12-21T13:00:00Z'));
    await GET();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('a failure in a data centre that has never seen a success', () => {
  async function seedKvElsewhere() {
    // A success served elsewhere: KV holds the copy, this data centre's cache nothing.
    // It is over an hour old, so GitHub is asked again.
    fetchMock.mockResolvedValueOnce(ok());
    await GET();
    cache.entries.clear();
    vi.useFakeTimers({ now: Date.now() + 61 * 60 * 1000, toFake: ['Date'] });
  }

  it('GitHub refusing (403) serves the KV copy as last-good, with a short browser lifetime', async () => {
    await seedKvElsewhere();
    fetchMock.mockResolvedValueOnce(refused());
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache-Status')).toBe('last-good');
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
    expect((await res.json())[0].version).toBe('2.48');
  });

  it('GitHub timing out serves the KV copy too', async () => {
    await seedKvElsewhere();
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Cache-Status')).toBe('last-good');
  });

  it('with nothing in KV either, a refusal is still a 502 and a timeout a 504', async () => {
    fetchMock.mockResolvedValueOnce(refused());
    expect((await GET()).status).toBe(502);
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    expect((await GET()).status).toBe(504);
  });

  it('without a KV binding the route behaves as before', async () => {
    kv.binding = null;
    fetchMock.mockResolvedValueOnce(refused());
    expect((await GET()).status).toBe(502);
  });

  it('a local copy from before the checksums is passed over for the KV one', async () => {
    const old = [{ tag: 'v2.51', assets: [{ name: 'x.zip' }] }];
    cache.entries.set('https://atsminiradio.com/__cache/firmware-releases/last-good', Response.json(old));
    kv.store.set('firmware-releases/last-good', JSON.stringify({ savedAt: Date.now() - 2 * 60 * 60 * 1000, releases: [{ tag: 'v2.51', assets: [{ name: 'x.zip', sha256: 'abc' }] }] }));
    fetchMock.mockResolvedValueOnce(refused());
    const res = await GET();
    expect(res.headers.get('x-cache-status')).toBe('last-good');
    expect((await res.json())[0].assets[0].sha256).toBe('abc');
  });

  it('the local last-good copy is used before an older KV copy', async () => {
    fetchMock.mockResolvedValueOnce(ok());
    await GET();
    cache.entries.delete('https://atsminiradio.com/__cache/firmware-releases');
    kv.store.set('firmware-releases/last-good', JSON.stringify({ savedAt: 0, releases: [] }));
    fetchMock.mockResolvedValueOnce(refused());
    const res = await GET();
    expect(res.headers.get('X-Cache-Status')).toBe('last-good');
    expect((await res.json())[0].version).toBe('2.48');
  });
});
