#!/usr/bin/env node
// App code (not a port).
//
// Builds the decoder map's basemap from Natural Earth 1:50m
// (public domain: https://www.naturalearthdata.com/about/terms-of-use/) into
// ONE file, public/data/map/v1/ne50m.json: land rings, coastlines and land
// borders, simplified by the app's own Visvalingam–Whyatt
// (src/sdr/decoders/mapSimplify.js), quantised and delta-encoded. The file
// is committed; nothing here runs in CI or at build time, and the app never
// downloads Natural Earth itself (it fetches the committed file, once).
//
//   node scripts/build-map-data.mjs --download /tmp/natural-earth-<date>
//       fetch the three GeoJSON files of release NE_VERSION into a NEW empty
//       directory (maintainer only; the files are data, never run)
//   node scripts/build-map-data.mjs --from /tmp/natural-earth-<date> [--out FILE]
//       build the file (default out: public/data/map/v1/ne50m.json)
//   node scripts/build-map-data.mjs --check [--file FILE] [--fixture] [--verbose]
//       validate: schema, integers, closed rings of at least 4 points,
//       coordinates in range, the 450 KB gzip budget, and (not --fixture) a
//       whole world's worth of lines

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { simplify } from '../src/sdr/decoders/mapSimplify.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = path.join(ROOT, 'public/data/map/v1/ne50m.json');

// The release the committed file was built from. The GeoJSON copies live in
// the Natural Earth vector repository, tagged per release.
export const NE_VERSION = '5.1.2';
const NE_BASE_URL = `https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v${NE_VERSION}/geojson/`;
const NE_HOME = 'https://www.naturalearthdata.com/';
const SOURCE_FILE = 'SOURCE.json';
const FILES = Object.freeze({
  land: 'ne_50m_land.geojson',
  coast: 'ne_50m_coastline.geojson',
  borders: 'ne_50m_admin_0_boundary_lines_land.geojson',
});

/** The budget: 450 KB gzip (decimal) at 1:50m. */
export const MAP_BUDGET_GZIP_BYTES = 450 * 1000;
export const SCHEMA_VERSION = 1;

/**
 * Tuned on Natural Earth 5.1.2: 0.01° steps (~1.1 km of
 * latitude, under one pixel at the map's top zoom of 1000 px/° only from
 * ~9 px/km, where 1:50m runs out of detail anyway), an effective area of
 * 1e-4 deg² (~1 km² at the equator) and rings under 1e-3 deg² dropped.
 */
export const DEFAULT_PARAMS = Object.freeze({ quant: 0.01, tolerance: 1e-4, minRingArea: 1e-3 });

const MINIMUMS = Object.freeze({ land: 1000, coast: 1000, borders: 300 });

const clampLon = lon => Math.max(-180, Math.min(180, lon));

/** Every ring of a (Multi)Polygon, every line of a (Multi)LineString. */
function linesOf(geometry) {
  if (!geometry) return [];
  switch (geometry.type) {
    case 'Polygon': return geometry.coordinates;
    case 'MultiPolygon': return geometry.coordinates.flat();
    case 'LineString': return [geometry.coordinates];
    case 'MultiLineString': return geometry.coordinates;
    default: return [];
  }
}

/** Shoelace area in deg², longitude weighted by cos(latitude). */
function ringArea(points) {
  let a = 0;
  for (let i = 0; i + 1 < points.length; i++) {
    const [x1, y1] = points[i];
    const [x2, y2] = points[i + 1];
    const k = Math.cos((((y1 + y2) / 2) * Math.PI) / 180);
    a += (x1 * y2 - x2 * y1) * k;
  }
  return Math.abs(a) / 2;
}

const isClosed = pts => pts.length > 2 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1];

/** Quantise, drop repeated points, delta-encode. */
function encode(points, quant) {
  const out = [];
  let px = null;
  let py = null;
  let lx = 0;
  let ly = 0;
  for (const [lon, lat] of points) {
    const x = Math.round(clampLon(lon) / quant) + 0;
    const y = Math.round(lat / quant) + 0;
    if (x === px && y === py) continue;
    out.push(x - lx, y - ly);
    lx = x;
    ly = y;
    px = x;
    py = y;
  }
  return out;
}

function encodeLayer(collection, { ring, quant, tolerance, minRingArea }) {
  const lines = [];
  for (const feature of collection.features ?? []) {
    for (const raw of linesOf(feature.geometry)) {
      const points = raw.map(([lon, lat]) => [clampLon(lon), lat]);
      if (points.length < 2) continue;
      const closed = ring || isClosed(points);
      if (closed && !isClosed(points)) points.push(points[0].slice());
      if (closed && ringArea(points) < minRingArea) continue;
      const kept = simplify(points, tolerance, { closed, geographic: true });
      const ints = encode(kept, quant);
      const n = ints.length / 2;
      if (closed ? n < 4 : n < 2) continue;
      lines.push(ints);
    }
  }
  return lines;
}

/**
 * @param {{ land: object, coast: object, borders: object, source: object }} input GeoJSON collections + SOURCE.json
 * @param {typeof DEFAULT_PARAMS} [params]
 */
export function buildMapData({ land, coast, borders, source }, params = DEFAULT_PARAMS) {
  const { quant } = params;
  return {
    v: SCHEMA_VERSION,
    source: {
      name: String(source.name),
      version: String(source.version),
      scale: String(source.scale),
      url: String(source.url),
    },
    quant,
    layers: {
      land: encodeLayer(land, { ...params, ring: true }),
      coast: encodeLayer(coast, { ...params, ring: false }),
      borders: encodeLayer(borders, { ...params, ring: false }),
    },
  };
}

/**
 * @param {object} json the parsed file
 * @param {{ fixture?: boolean, bytes?: Buffer }} [options]
 * @returns {{ errors: string[], stats: object }}
 */
export function checkMapData(json, { fixture = false, bytes } = {}) {
  const errors = [];
  const stats = {};
  if (!json || typeof json !== 'object') return { errors: ['not an object'], stats };
  if (json.v !== SCHEMA_VERSION) errors.push(`v is ${json.v}, expected ${SCHEMA_VERSION}`);
  const keys = Object.keys(json).sort().join(',');
  if (keys !== 'layers,quant,source,v') errors.push(`top-level keys are ${keys}`);
  for (const field of ['name', 'version', 'scale', 'url']) {
    if (typeof json.source?.[field] !== 'string' || !json.source[field]) errors.push(`source.${field} missing`);
  }
  const { quant } = json;
  if (!(typeof quant === 'number' && quant > 0 && quant <= 1)) errors.push('quant must be in (0, 1]');
  const layerNames = Object.keys(json.layers ?? {}).sort().join(',');
  if (layerNames !== 'borders,coast,land') errors.push(`layers are ${layerNames}`);
  if (errors.length) return { errors, stats };
  const maxX = Math.round(180 / quant);
  const maxY = Math.round(90 / quant);
  for (const name of ['land', 'coast', 'borders']) {
    const lines = json.layers[name];
    if (!Array.isArray(lines)) {
      errors.push(`${name}: not an array`);
      continue;
    }
    let points = 0;
    lines.forEach((line, i) => {
      const where = `${name}[${i}]`;
      if (!Array.isArray(line) || line.length % 2 || line.length < 4) {
        errors.push(`${where}: needs an even number (≥ 4) of integers`);
        return;
      }
      if (!line.every(Number.isInteger)) {
        errors.push(`${where}: not all integers`);
        return;
      }
      let x = 0;
      let y = 0;
      for (let j = 0; j < line.length; j += 2) {
        x += line[j];
        y += line[j + 1];
        if (Math.abs(x) > maxX || Math.abs(y) > maxY) {
          errors.push(`${where}: point ${j / 2} out of range`);
          return;
        }
      }
      const n = line.length / 2;
      points += n;
      if (name === 'land') {
        if (n < 4) errors.push(`${where}: a ring needs at least 4 points, has ${n}`);
        if (x !== line[0] || y !== line[1]) errors.push(`${where}: ring not closed`);
      }
    });
    stats[name] = { lines: lines.length, points };
    if (!fixture && lines.length < MINIMUMS[name]) {
      errors.push(`${name}: ${lines.length} lines, expected at least ${MINIMUMS[name]}`);
    }
  }
  if (bytes) {
    stats.raw = bytes.length;
    stats.gzip = gzipSync(bytes, { level: 9 }).length;
    if (stats.gzip > MAP_BUDGET_GZIP_BYTES) errors.push(`gzip ${stats.gzip} B over the ${MAP_BUDGET_GZIP_BYTES} B budget`);
  }
  if (!fixture && (json.source.name !== 'Natural Earth' || json.source.scale !== '1:50m')) {
    errors.push('source must be Natural Earth 1:50m');
  }
  return { errors, stats };
}

async function download(dir) {
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} is not empty: download into a new, empty directory`);
  mkdirSync(dir, { recursive: true });
  for (const name of Object.values(FILES)) {
    const response = await fetch(`${NE_BASE_URL}${name}`);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    const text = await response.text();
    JSON.parse(text); // data, not code: refuse anything that is not JSON
    writeFileSync(path.join(dir, name), text);
    process.stdout.write(`${name}: ${text.length} bytes\n`);
  }
  const source = { name: 'Natural Earth', version: NE_VERSION, scale: '1:50m', url: NE_HOME, files: NE_BASE_URL, downloaded: new Date().toISOString().slice(0, 10) };
  writeFileSync(path.join(dir, SOURCE_FILE), `${JSON.stringify(source, null, 2)}\n`);
}

function readInput(from) {
  const read = name => JSON.parse(readFileSync(path.join(from, name), 'utf8'));
  return { land: read(FILES.land), coast: read(FILES.coast), borders: read(FILES.borders), source: read(SOURCE_FILE) };
}

function numberArg(argv, name, fallback) {
  const i = argv.indexOf(name);
  if (i < 0) return fallback;
  const value = Number(argv[i + 1]);
  if (!(value >= 0)) throw new Error(`${name} needs a number`);
  return value;
}

function build(argv, from, out) {
  const params = {
    quant: numberArg(argv, '--quant', DEFAULT_PARAMS.quant),
    tolerance: numberArg(argv, '--tolerance', DEFAULT_PARAMS.tolerance),
    minRingArea: numberArg(argv, '--min-ring-area', DEFAULT_PARAMS.minRingArea),
  };
  const json = buildMapData(readInput(from), params);
  const text = JSON.stringify(json);
  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, text);
  const { stats } = checkMapData(json, { fixture: true, bytes: Buffer.from(text) });
  process.stdout.write(`${path.relative(ROOT, out)}: ${JSON.stringify(stats)}\n`);
}

function check(file, { fixture, verbose }) {
  const bytes = readFileSync(file);
  const { errors, stats } = checkMapData(JSON.parse(bytes.toString('utf8')), { fixture, bytes });
  if (verbose || errors.length === 0) process.stdout.write(`${path.relative(ROOT, file)}: ${JSON.stringify(stats)}\n`);
  if (errors.length) {
    process.stderr.write(`${errors.slice(0, 50).join('\n')}\n`);
    return 1;
  }
  return 0;
}

async function main(argv) {
  const arg = name => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  try {
    if (argv.includes('--download')) {
      await download(path.resolve(arg('--download')));
      return 0;
    }
    if (argv.includes('--from')) {
      build(argv, path.resolve(arg('--from')), path.resolve(arg('--out') ?? DEFAULT_OUT));
      return 0;
    }
    if (argv.includes('--check')) {
      return check(path.resolve(arg('--file') ?? DEFAULT_OUT), { fixture: argv.includes('--fixture'), verbose: argv.includes('--verbose') });
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 1;
  }
  process.stderr.write('usage: build-map-data.mjs --download DIR | --from DIR [--out FILE] | --check [--file FILE] [--fixture] [--verbose]\n');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2));
}
