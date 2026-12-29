// App code (not a port).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildAviationData } from '../../scripts/build-aviation-data.mjs';
import { getAviationTile, resetAviationCache, useAviationTiles } from '@/sdr/aviation/load.js';
import { DATA_PATH } from '@/sdr/aviation/tiles.js';

const FIXTURE = path.resolve(__dirname, '../fixtures/ourairports');
const read = name => readFileSync(path.join(FIXTURE, name), 'utf8');
const built = buildAviationData(
  { airports: read('airports.csv'), frequencies: read('airport-frequencies.csv'), navaids: read('navaids.csv') },
  { sourceDate: '2026-10-24' },
);
const FILES = new Map(built.files.map(f => [DATA_PATH + f.name, f.text]));

let calls;
let failNext;
beforeEach(() => {
  resetAviationCache();
  calls = [];
  failNext = 0;
  vi.stubGlobal('fetch', vi.fn(async url => {
    calls.push(url);
    if (failNext > 0) {
      failNext -= 1;
      throw new TypeError('offline');
    }
    const text = FILES.get(url);
    return text == null
      ? { ok: false, status: 404, json: async () => ({}) }
      : { ok: true, status: 200, json: async () => JSON.parse(text) };
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe('useAviationTiles', () => {
  it('fetches the index on mount and only the tiles near the point, once each', async () => {
    const { result } = renderHook(() => useAviationTiles());
    await waitFor(() => expect(result.current.status).toBe('ready'));
    expect(result.current.index.sourceDate).toBe('2026-10-24');
    expect(calls).toEqual([`${DATA_PATH}index.json`]);
    let tiles;
    await act(async () => { tiles = await result.current.loadNear({ lat: 51.5, lon: -0.1 }, 100); });
    expect(tiles.map(t => t.id)).toEqual(['t40_-30', 't40_0']);
    expect(result.current.tiles).toHaveLength(2);
    await act(async () => { await result.current.loadNear({ lat: 52.2, lon: 21 }, 100); });
    // The requests name tiles only: no coordinate, no query string.
    expect(calls).toEqual([`${DATA_PATH}index.json`, `${DATA_PATH}t40_-30.json`, `${DATA_PATH}t40_0.json`]);
    expect(calls.every(url => !url.includes('?'))).toBe(true);
  });

  it('finds an airport by code through its tile', async () => {
    const { result } = renderHook(() => useAviationTiles());
    let airport;
    await act(async () => { airport = await result.current.loadCode('krk'); });
    expect(airport.ident).toBe('EPKK');
    expect(result.current.tiles.map(t => t.id)).toEqual(['t40_0']);
    await act(async () => { airport = await result.current.loadCode('ZZZZ'); });
    expect(airport).toBeNull();
    expect(result.current.status).toBe('ready');
  });

  it('reports a network error and tries again on the next call', async () => {
    failNext = 1;
    const { result } = renderHook(() => useAviationTiles());
    await waitFor(() => expect(result.current.status).toBe('error'));
    expect(result.current.error).toBe('network');
    let tiles;
    await act(async () => { tiles = await result.current.loadNear({ lat: 52.2, lon: 21 }); });
    expect(tiles.map(t => t.id)).toEqual(['t40_0']);
    expect(result.current.status).toBe('ready');
    expect(result.current.error).toBeNull();
  });

  it('reports a missing tile as a network error and forgets it', async () => {
    await expect(getAviationTile('t0_0')).rejects.toMatchObject({ code: 'network' });
    await expect(getAviationTile('t0_0')).rejects.toMatchObject({ code: 'network' });
    expect(calls.filter(u => u.endsWith('t0_0.json'))).toHaveLength(2);
  });
});
