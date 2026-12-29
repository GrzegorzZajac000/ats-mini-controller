// App code (not a port).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAP_BUDGET_GZIP_BYTES, buildMapData, checkMapData } from '../../scripts/build-map-data.mjs';
import { decodeMapData } from '@/features/sdr/SdrDecoderViews/map/mapData';

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/build-map-data.mjs');
const FIXTURE = path.join(ROOT, 'tests/fixtures/naturalearth');
const COMMITTED = path.join(ROOT, 'public/data/map/v1/ne50m.json');

const run = args => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

let temp;
let outA;
let outB;
beforeAll(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'map-'));
  outA = path.join(temp, 'a.json');
  outB = path.join(temp, 'b.json');
  for (const out of [outA, outB]) {
    const r = run(['--from', FIXTURE, '--out', out]);
    expect(r.status, r.stderr).toBe(0);
  }
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('build-map-data on the fixture', () => {
  it('writes the same bytes on two runs', () => {
    expect(readFileSync(outA, 'utf8')).toBe(readFileSync(outB, 'utf8'));
  });

  it('writes the schema the app decodes, with the source recorded', () => {
    const json = JSON.parse(readFileSync(outA, 'utf8'));
    expect(json.v).toBe(1);
    expect(json.source).toMatchObject({ name: 'Natural Earth', version: 'fixture', scale: '1:50m' });
    expect(json.quant).toBeGreaterThan(0);
    expect(Object.keys(json.layers).sort()).toEqual(['borders', 'coast', 'land']);
    for (const layer of Object.values(json.layers)) {
      for (const line of layer) {
        expect(line.length % 2).toBe(0);
        expect(line.every(Number.isInteger)).toBe(true);
      }
    }
    const data = decodeMapData(json);
    expect(data.layers.borders).toHaveLength(1);
  });

  it('keeps land rings closed with at least 4 points, holes included, drops specks', () => {
    const data = decodeMapData(JSON.parse(readFileSync(outA, 'utf8')));
    // the outer ring, its hole, two islands; the 0.001° speck is gone
    expect(data.layers.land).toHaveLength(4);
    for (const ring of data.layers.land) {
      const c = ring.coords;
      expect(c.length / 2).toBeGreaterThanOrEqual(4);
      expect([c[0], c[1]]).toEqual([c.at(-2), c.at(-1)]);
    }
  });

  it('simplifies (fewer points than the source) but keeps the shape', () => {
    const src = JSON.parse(readFileSync(path.join(FIXTURE, 'ne_50m_land.geojson'), 'utf8'));
    const outer = src.features[0].geometry.coordinates[0];
    const data = decodeMapData(JSON.parse(readFileSync(outA, 'utf8')));
    const ring = data.layers.land.find(r => r.bbox[0] < 16 && r.bbox[2] > 24);
    expect(ring.coords.length / 2).toBeLessThan(outer.length);
    expect(ring.coords.length / 2).toBeGreaterThan(20);
    expect(ring.bbox[0]).toBeCloseTo(Math.min(...outer.map(p => p[0])), 1);
    expect(ring.bbox[3]).toBeCloseTo(Math.max(...outer.map(p => p[1])), 1);
  });

  it('keeps longitudes inside ±180', () => {
    const data = decodeMapData(JSON.parse(readFileSync(outA, 'utf8')));
    for (const layer of Object.values(data.layers)) {
      for (const line of layer) {
        for (let i = 0; i < line.coords.length; i += 2) expect(Math.abs(line.coords[i])).toBeLessThanOrEqual(180);
      }
    }
  });

  it('--check --fixture accepts the fixture build and refuses a broken file', () => {
    expect(run(['--check', '--fixture', '--file', outA]).status).toBe(0);
    const bad = path.join(temp, 'bad.json');
    const json = JSON.parse(readFileSync(outA, 'utf8'));
    json.layers.land[0] = json.layers.land[0].slice(0, 4); // an open, 2-point ring
    writeFileSync(bad, JSON.stringify(json));
    const r = run(['--check', '--fixture', '--file', bad]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/land/);
    writeFileSync(bad, JSON.stringify({ ...JSON.parse(readFileSync(outA, 'utf8')), v: 2 }));
    expect(run(['--check', '--fixture', '--file', bad]).status).toBe(1);
  });

  it('checkMapData without --fixture wants a real world (minimum counts)', () => {
    const json = JSON.parse(readFileSync(outA, 'utf8'));
    expect(checkMapData(json, { fixture: true }).errors).toEqual([]);
    expect(checkMapData(json, { fixture: false }).errors.join('\n')).toMatch(/at least/);
  });

  it('buildMapData is pure (same input, same output object)', () => {
    const read = name => JSON.parse(readFileSync(path.join(FIXTURE, name), 'utf8'));
    const input = {
      land: read('ne_50m_land.geojson'),
      coast: read('ne_50m_coastline.geojson'),
      borders: read('ne_50m_admin_0_boundary_lines_land.geojson'),
      source: read('SOURCE.json'),
    };
    expect(JSON.stringify(buildMapData(input))).toBe(readFileSync(outA, 'utf8'));
  });

  it('refuses to download into a directory that is not empty', () => {
    const r = run(['--download', FIXTURE]);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/not empty/);
  });
});

describe('the committed map data', () => {
  it('exists, passes --check and is inside the 450 KB gzip budget', () => {
    expect(existsSync(COMMITTED)).toBe(true);
    const r = run(['--check']);
    expect(r.status, r.stderr).toBe(0);
    const gz = gzipSync(readFileSync(COMMITTED), { level: 9 }).length;
    expect(MAP_BUDGET_GZIP_BYTES).toBe(450 * 1000);
    expect(gz).toBeLessThanOrEqual(MAP_BUDGET_GZIP_BYTES);
    const data = decodeMapData(JSON.parse(readFileSync(COMMITTED, 'utf8')));
    expect(data.source).toMatchObject({ name: 'Natural Earth', scale: '1:50m' });
    expect(data.layers.land.length).toBeGreaterThan(1000);
  });
});
