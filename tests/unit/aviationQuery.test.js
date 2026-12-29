// App code (not a port).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildAviationData } from '../../scripts/build-aviation-data.mjs';
import {
  airportByCode, findByCode, kmToBox, loadIndex, loadTile, nearestAirports, nearestNavaids, searchByName, tilesNear,
} from '@/sdr/aviation/query.js';
import { haversineKm } from '@/sdr/aviation/geo.js';
import { DATA_PATH } from '@/sdr/aviation/tiles.js';

const FIXTURE = path.resolve(__dirname, '../fixtures/ourairports');
const read = name => readFileSync(path.join(FIXTURE, name), 'utf8');

// The fixture built in memory and served through an injected fetchJson, the
// way the browser loader serves the committed files.
let files;
let fetchJson;
let index;
let tiles;
const requested = [];
beforeAll(async () => {
  const built = buildAviationData(
    { airports: read('airports.csv'), frequencies: read('airport-frequencies.csv'), navaids: read('navaids.csv') },
    { sourceDate: '2026-10-24' },
  );
  files = new Map(built.files.map(f => [DATA_PATH + f.name, JSON.parse(f.text)]));
  fetchJson = async url => {
    requested.push(url);
    if (!files.has(url)) throw new Error(`404 ${url}`);
    return structuredClone(files.get(url));
  };
  index = await loadIndex(fetchJson);
  tiles = await Promise.all(index.tiles.map(t => loadTile(fetchJson, t.id)));
});

const WARSAW = { lat: 52.2297, lon: 21.0122 };

describe('aviation index', () => {
  it('loads the index with its schema and date', () => {
    expect(index.schema).toBe(1);
    expect(index.sourceDate).toBe('2026-10-24');
    expect(index.tiles.map(t => t.id).sort()).toEqual(['t-20_-180', 't-20_150', 't20_-120', 't20_-150', 't40_-30', 't40_0', 't60_-150']);
    expect(requested[0]).toBe(`${DATA_PATH}index.json`);
  });

  it('refuses an index of another schema', async () => {
    await expect(loadIndex(async () => ({ schema: 2, tiles: [], codes: {} }))).rejects.toThrow(/schema/);
  });

  it('finds the tile of an ICAO, IATA or local code, case-insensitive', () => {
    expect(findByCode(index, 'EPWA')).toBe('t40_0');
    expect(findByCode(index, 'waw')).toBe('t40_0');
    expect(findByCode(index, ' lhr ')).toBe('t40_-30');
    expect(findByCode(index, 'KSFO')).toBe('t20_-150');
    // Local idents are not in the index: they are found by name inside a loaded tile.
    expect(findByCode(index, 'pl-0099')).toBeNull();
    expect(airportByCode(tiles, 'pl-0099').type).toBe('heliport');
    expect(findByCode(index, 'EPNF')).toBeNull();
    expect(findByCode(index, '')).toBeNull();
  });
});

describe('tilesNear', () => {
  it('names only the tile around a point far from every edge', () => {
    expect(tilesNear(index, WARSAW)).toEqual(['t40_0']);
  });

  it('crosses a tile edge: London reaches both sides of the Greenwich meridian', () => {
    expect(tilesNear(index, { lat: 51.5, lon: -0.1 }, 100)).toEqual(['t40_-30', 't40_0']);
    expect(tilesNear(index, { lat: 51.5, lon: -2.5 }, 100)).toEqual(['t40_-30']);
  });

  it('crosses the antimeridian', () => {
    expect(tilesNear(index, { lat: -16, lon: 179.9 }, 250).sort()).toEqual(['t-20_-180', 't-20_150']);
    expect(tilesNear(index, { lat: -16, lon: -179.9 }, 250)[0]).toBe('t-20_-180');
  });

  it('lists nothing in the open ocean', () => {
    expect(tilesNear(index, { lat: -50, lon: -100 }, 250)).toEqual([]);
  });
});

describe('nearest airports and navaids', () => {
  it('orders airports by distance with haversine distances and bearings', () => {
    const near = nearestAirports(tiles, WARSAW, { limit: 6 });
    expect(near.map(n => n.airport.ident)).toEqual(['PL-0099', 'EPWA', 'EPBC', 'EPMO', 'EPLL', 'EPKT']);
    const want = { 'PL-0099': [6.948, 11.18], EPWA: [7.724, 203.52], EPBC: [8.158, 302.43], EPMO: [34.704, 315.3], EPLL: [124.14, 243.59], EPKT: [236.873, 215.26] };
    for (const n of near) {
      const [km, deg] = want[n.airport.ident];
      expect(Math.abs(n.km - km), n.airport.ident).toBeLessThan(0.1);
      expect(Math.abs(n.bearingDeg - deg), n.airport.ident).toBeLessThan(0.1);
    }
  });

  it('stops at maxKm when given (the radius the tiles were loaded with)', () => {
    expect(nearestAirports(tiles, WARSAW, { maxKm: 30 }).map(n => n.airport.ident)).toEqual(['PL-0099', 'EPWA', 'EPBC']);
    expect(nearestAirports(tiles, WARSAW, { limit: 2, maxKm: 30 })).toHaveLength(2);
  });

  it('resolves every index code to the airport that claimed it', () => {
    // EPXI publishes ICAO code EPXJ; the heliport PL-0300 shares the IATA
    // code WAW with EPWA, and the larger airport keeps it.
    expect(findByCode(index, 'EPXJ')).toBe('t40_0');
    expect(airportByCode(tiles, 'epxj').ident).toBe('EPXI');
    expect(airportByCode(tiles, 'EPXJ').icao).toBe('EPXJ');
    expect(airportByCode(tiles, 'EPWA').icao).toBe('');
    expect(airportByCode(tiles, 'WAW').ident).toBe('EPWA');
    expect(airportByCode([...tiles].reverse(), 'WAW').ident).toBe('EPWA');
    for (const [code, id] of Object.entries(index.codes)) {
      expect(airportByCode(tiles.filter(t => t.id === id), code), code).not.toBeNull();
    }
  });

  it('defaults to six', () => {
    expect(nearestAirports(tiles, WARSAW)).toHaveLength(6);
  });

  it('carries decoded frequencies with carriers and spacing', () => {
    const epwa = airportByCode(tiles, 'waw');
    expect(epwa.name).toBe('Warsaw Chopin Airport');
    expect(epwa.iata).toBe('WAW');
    expect(epwa.tile).toBe('t40_0');
    const twr = epwa.frequencies.find(f => f.code === 'TWR');
    expect(twr).toMatchObject({ channel: '118.305', hz: 118_300_000, spacing: 8.33, band: 'vhf' });
    expect(epwa.frequencies[0].code).toBe('TWR');
    const uhf = airportByCode(tiles, 'EPSN').frequencies.find(f => f.band === 'uhf');
    expect(uhf).toMatchObject({ channel: '257.800', hz: 257_800_000, spacing: 25 });
    expect(airportByCode(tiles, 'NOPE')).toBeNull();
  });

  it('lists navaids within maxKm, nearest first', () => {
    const navs = nearestNavaids(tiles, WARSAW, { maxKm: 150 });
    expect(navs.map(n => n.navaid.ident)).toEqual(['OKE', 'WA', 'WAR', 'MOD']);
    expect(Math.abs(navs[0].km - 7.532)).toBeLessThan(0.1);
    expect(navs.find(n => n.navaid.ident === 'WAR').navaid).toMatchObject({ type: 'VOR-DME', hz: 114_900_000 });
    expect(navs.find(n => n.navaid.ident === 'WA').navaid).toMatchObject({ type: 'NDB', hz: 373_000, name: 'Warszawa "Ochota"' });
    expect(nearestNavaids(tiles, WARSAW, { maxKm: 300 }).map(n => n.navaid.ident)).toEqual(['OKE', 'WA', 'WAR', 'MOD', 'BAL', 'FAR']);
    expect(nearestNavaids(tiles, WARSAW, { limit: 2, maxKm: 300 })).toHaveLength(2);
  });
});

describe('searchByName', () => {
  it('matches without diacritics or case', () => {
    expect(searchByName(tiles, 'lodz').map(a => a.ident)).toEqual(['EPLL']);
    expect(searchByName(tiles, 'GDANSK').map(a => a.ident)).toEqual(['EPGD']);
    expect(searchByName(tiles, 'swidwin').map(a => a.ident)).toEqual(['EPSN']);
  });

  it('puts an exact code first, then names that start with the text, then the rest', () => {
    expect(searchByName(tiles, 'london').map(a => a.ident)).toEqual(['EGKK', 'EGLL', 'EGSS']);
    expect(searchByName(tiles, 'krk')[0].ident).toBe('EPKK');
    expect(searchByName(tiles, 'warsaw').map(a => a.ident)).toEqual(['EPWA', 'EPMO']);
    // A name that starts with the text beats a municipality that does.
    expect(searchByName(tiles, 'warsz').map(a => a.ident)).toEqual(['EPBC', 'PL-0099']);
    expect(searchByName(tiles, 'brodno').map(a => a.name)).toEqual(['Szpital "Bródno" Heliport']);
  });

  it('honours the limit and ignores blank text', () => {
    expect(searchByName(tiles, 'a', { limit: 3 })).toHaveLength(3);
    expect(searchByName(tiles, '   ')).toEqual([]);
  });
});

describe('kmToBox', () => {
  // Brute force: the nearest of many points along the four edges.
  const brute = (p, [south, west, north, east]) => {
    let best = Infinity;
    const steps = 4000;
    for (let i = 0; i <= steps; i += 1) {
      const lat = south + (north - south) * i / steps;
      const lon = west + (east - west) * i / steps;
      for (const q of [{ lat, lon: west }, { lat, lon: east }, { lat: south, lon }, { lat: north, lon }]) {
        best = Math.min(best, haversineKm(p, q));
      }
    }
    return best;
  };

  it.each([
    ['70°N beside a box that spans it', { lat: 70, lon: 10 }, [60, 30, 80, 60]],
    ['70°N above and west of a box', { lat: 70, lon: 10 }, [40, 30, 60, 60]],
    ['80°N far along a meridian', { lat: 80, lon: -40 }, [60, 0, 80, 30]],
    ['70°S beside a box', { lat: -70, lon: 100 }, [-80, 120, -60, 150]],
    ['mid-latitude', { lat: 45, lon: 5 }, [20, 30, 40, 60]],
  ])('%s', (_label, p, box) => {
    const exact = kmToBox(p, box);
    const sampled = brute(p, box);
    expect(exact).toBeLessThanOrEqual(sampled + 1e-6);
    expect(sampled - exact).toBeLessThan(0.5);
  });

  it('is 0 inside the box', () => {
    expect(kmToBox({ lat: 50, lon: 20 }, [40, 0, 60, 30])).toBe(0);
  });
});
