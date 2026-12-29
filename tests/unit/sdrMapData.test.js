// App code (not a port).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAP_DATA_URL, decodeMapData, loadMapData, resetMapData } from '@/features/sdr/SdrDecoderViews/map/mapData';

const FIXTURE = Object.freeze({
  v: 1,
  source: { name: 'Natural Earth', version: '5.1.2', scale: '1:50m', url: 'https://example.invalid/' },
  quant: 0.01,
  layers: {
    // ring 10,20 → 10.5,20 → 10.5,20.25 → 10,20 (closed)
    land: [[1000, 2000, 50, 0, 0, 25, -50, -25]],
    coast: [[-17950, -500, -60, 10]],
    borders: [[0, 0, 1, 1, 1, 1]],
  },
});

function okResponse(body) {
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) };
}

let fetchSpy;
beforeEach(() => {
  resetMapData();
  fetchSpy = vi.fn(async () => okResponse(FIXTURE));
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetMapData();
});

describe('mapData', () => {
  it('decodes delta-encoded quantised coordinates to degrees', () => {
    const data = decodeMapData(FIXTURE);
    expect(data.v).toBe(1);
    expect(data.source.version).toBe('5.1.2');
    const [ring] = data.layers.land;
    expect(Array.from(ring.coords)).toEqual([10, 20, 10.5, 20, 10.5, 20.25, 10, 20]);
    expect(ring.bbox).toEqual([10, 20, 10.5, 20.25]);
    const [coast] = data.layers.coast;
    expect(Array.from(coast.coords)).toEqual([-179.5, -5, -180.1, -4.9].map(x => x));
    expect(Array.from(data.layers.borders[0].coords)).toEqual([0, 0, 0.01, 0.01, 0.02, 0.02]);
  });

  it('decodes without float drift (integers first, then the scale)', () => {
    const long = { ...FIXTURE, layers: { land: [], coast: [[0, 0, ...Array(2000).fill(1)]], borders: [] } };
    const coords = decodeMapData(long).layers.coast[0].coords;
    expect(coords.at(-1)).toBe(10); // 1000 × 0.01, not 9.99999…
  });

  it('rejects a bad version or shape', () => {
    expect(() => decodeMapData({ ...FIXTURE, v: 2 })).toThrow(/version/);
    expect(() => decodeMapData({ ...FIXTURE, layers: { land: [] } })).toThrow();
    expect(() => decodeMapData({ ...FIXTURE, quant: 0 })).toThrow();
    expect(() => decodeMapData(null)).toThrow();
  });

  it('fetches the one file once and caches it', async () => {
    const a = loadMapData();
    const b = loadMapData();
    expect(a).toBe(b);
    const data = await a;
    expect(await loadMapData()).toBe(data);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toBe('/data/map/v1/ne50m.json');
    expect(MAP_DATA_URL).toBe('/data/map/v1/ne50m.json');
  });

  it('does not fetch until asked', () => {
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a bad v and forgets the failure, so the next open retries', async () => {
    fetchSpy.mockImplementationOnce(async () => okResponse({ ...FIXTURE, v: 9 }));
    await expect(loadMapData()).rejects.toThrow(/version/);
    const data = await loadMapData();
    expect(data.v).toBe(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('rejects an HTTP error and a network error', async () => {
    fetchSpy.mockImplementationOnce(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    await expect(loadMapData()).rejects.toThrow(/404/);
    fetchSpy.mockImplementationOnce(async () => { throw new TypeError('offline'); });
    await expect(loadMapData()).rejects.toThrow(/offline/);
    await expect(loadMapData()).resolves.toMatchObject({ v: 1 });
  });
});
