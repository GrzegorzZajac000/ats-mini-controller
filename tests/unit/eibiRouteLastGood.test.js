import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_CACHE_KEYS } from '@/const/apiCacheKeys';

// /api/eibi was the one cached route with no last-good copy: when
// eibispace.de was slow or down after the 6-hour entry expired, every reader
// got a 502/504 instead of the schedule they had an hour ago.

function memoryCache() {
  const entries = new Map();
  return {
    entries,
    match: vi.fn(async request => entries.get(request.url)?.clone()),
    put: vi.fn(async (request, response) => { entries.set(request.url, response.clone()); }),
  };
}
// ISO-8859-1 bytes: "Bogotá" with 0xE1.
const LATIN1 = new Uint8Array([...new TextEncoder().encode('kHz:75;Time(UTC):93;Days:59;ITU:49;Station:201\n6010;0000-2400;;CLM;Bogot'), 0xe1, 0x0a]);
const upstream = () => new Response(LATIN1, { headers: { etag: '"e1"', 'last-modified': 'Sun, 29 Nov 2026 10:00:00 GMT' } });
const get = (headers = {}) => new Request('https://atsminiradio.com/api/eibi', { headers });

let cache;
let fetchMock;
let GET;
beforeEach(async () => {
  vi.resetModules();
  cache = memoryCache();
  vi.stubGlobal('caches', { default: cache });
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  ({ GET } = await import('@/app/api/eibi/route'));
});
afterEach(() => vi.unstubAllGlobals());

async function seed() {
  fetchMock.mockImplementationOnce(async () => upstream());
  const res = await GET(get());
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('Bogotá');
  cache.entries.delete(API_CACHE_KEYS.eibi);
}

describe('/api/eibi last-good copy', () => {
  it('a success also stores a long-lived copy', async () => {
    await seed();
    expect([...cache.entries.keys()]).toContain(`${API_CACHE_KEYS.eibi}/last-good`);
  });

  for (const [what, failure] of [
    ['a refusal', async () => new Response('down', { status: 503 })],
    ['a timeout', async () => { throw new DOMException('timed out', 'TimeoutError'); }],
    ['an unreachable host', async () => { throw new TypeError('fetch failed'); }],
  ]) {
    it(`${what} serves the last-good copy with a short browser lifetime`, async () => {
      await seed();
      fetchMock.mockImplementationOnce(failure);
      const res = await GET(get());
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Cache-Status')).toBe('last-good');
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
      expect(await res.text()).toContain('Bogotá');
    });
  }

  it('the last-good copy still answers a matching If-None-Match with 304', async () => {
    await seed();
    fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
    const res = await GET(get({ 'if-none-match': 'W/"e1"' }));
    expect(res.status).toBe(304);
  });

  it('with no copy at all, a refusal is still a 502 and a timeout a 504', async () => {
    fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
    expect((await GET(get())).status).toBe(502);
    fetchMock.mockImplementationOnce(async () => { throw new DOMException('timed out', 'TimeoutError'); });
    expect((await GET(get())).status).toBe(504);
  });
});
