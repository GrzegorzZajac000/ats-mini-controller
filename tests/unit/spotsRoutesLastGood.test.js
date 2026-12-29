import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_CACHE_KEYS } from '@/const/apiCacheKeys';

// /api/dxc and /api/pota re-read their fresh key after it had just missed, so
// the "last good copy" their comments promised could never be served: a slow
// HamQTH became 22 504s in a week of November 2026. They now keep a long-lived
// second entry, like /api/solar and /api/firmware-releases.

function memoryCache() {
  const entries = new Map();
  return {
    entries,
    match: vi.fn(async request => entries.get(request.url)?.clone()),
    put: vi.fn(async (request, response) => { entries.set(request.url, response.clone()); }),
  };
}

const DXC_LINE = 'SP1ABC^14074.0^DL1XYZ^FT8 -12dB^"1412 2026-11-30"^^^EU^20m^Germany^230\n';
const POTA = [{ activator: 'K1ABC', frequency: '14074', mode: 'FT8', reference: 'US-0001', name: 'Park', spotTime: '2026-11-30T14:12:00', locationDesc: 'US-MA', comments: '' }];

const routes = {
  dxc: { path: '@/app/api/dxc/route', key: API_CACHE_KEYS.dxc, ok: () => new Response(DXC_LINE) },
  pota: { path: '@/app/api/pota/route', key: API_CACHE_KEYS.pota, ok: () => Response.json(POTA) },
};

for (const [name, route] of Object.entries(routes)) {
  describe(`/api/${name}`, () => {
    let cache;
    let fetchMock;
    let GET;
    beforeEach(async () => {
      vi.resetModules();
      cache = memoryCache();
      vi.stubGlobal('caches', { default: cache });
      fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      ({ GET } = await import(route.path));
    });
    afterEach(() => vi.unstubAllGlobals());

    async function seed() {
      fetchMock.mockImplementationOnce(async () => route.ok());
      const res = await GET();
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.spots.length).toBeGreaterThan(0);
      // The fresh entry expires after a minute; only the long-lived one is left.
      cache.entries.delete(route.key);
      return body;
    }

    it('a success also stores a long-lived last-good copy', async () => {
      await seed();
      expect([...cache.entries.keys()]).toContain(`${route.key}/last-good`);
    });

    it('an upstream refusal serves the last-good copy with a one-minute browser lifetime', async () => {
      const body = await seed();
      fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
      const res = await GET();
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Cache-Status')).toBe('last-good');
      expect(res.headers.get('Cache-Control')).toBe('public, max-age=60');
      expect(await res.json()).toEqual(body);
    });

    it('an upstream timeout serves the last-good copy too', async () => {
      await seed();
      fetchMock.mockImplementationOnce(async () => { throw new DOMException('timed out', 'TimeoutError'); });
      const res = await GET();
      expect(res.status).toBe(200);
      expect(res.headers.get('X-Cache-Status')).toBe('last-good');
    });

    it('with no copy at all, a refusal is still a 502 and a timeout a 504', async () => {
      fetchMock.mockImplementationOnce(async () => new Response('down', { status: 503 }));
      expect((await GET()).status).toBe(502);
      fetchMock.mockImplementationOnce(async () => { throw new DOMException('timed out', 'TimeoutError'); });
      expect((await GET()).status).toBe(504);
    });
  });
}
