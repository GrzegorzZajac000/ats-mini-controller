#!/usr/bin/env node
// App code (not a port).
//
// Builds the Aviation data of the RTL-SDR Stations tab from the OurAirports
// CSVs (public domain, Unlicense: https://ourairports.com/data/) into
// public/data/aviation/v1/: index.json plus one columnar JSON file per
// 20° × 30° tile (layout in src/sdr/aviation/tiles.js). The files are
// committed; nothing here runs in CI or at build time.
//
//   node scripts/build-aviation-data.mjs --download /tmp/ourairports-<date>
//       fetch airports.csv, airport-frequencies.csv and navaids.csv into a
//       NEW empty directory (maintainer only; the CSVs are data, never run)
//   node scripts/build-aviation-data.mjs --from /tmp/ourairports-<date> [--out DIR] [--date YYYY-MM-DD]
//       build the files (default out: public/data/aviation/v1)
//   node scripts/build-aviation-data.mjs --check [--out DIR] [--verbose] [--fixture]
//       validate the files: schema, sorted, no duplicates, types and ranges,
//       sizes, every tile listed, every code resolving; at least 5000
//       airports and 5000 navaids (--fixture: a test build, no minimum)
//
// Refresh by hand once a quarter and before a release.

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import { parseCsv } from '../src/sdr/aviation/csv.js';
import { channelToHz, normaliseChannel } from '../src/sdr/aviation/channels.js';
import {
  AIRPORT_TYPES, BUDGETS, COLUMNS, FREQUENCY_CODES, NAVAID_TYPES, SCHEMA, TILE_LAT_DEG, TILE_LON_DEG,
  TYPE_LETTERS, claimCodes, tileBbox, tileId,
} from '../src/sdr/aviation/tiles.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_OUT = path.join(ROOT, 'public/data/aviation/v1');
const SOURCE_URL = 'https://davidmegginson.github.io/ourairports-data/';
const CSV_FILES = Object.freeze({ airports: 'airports.csv', frequencies: 'airport-frequencies.csv', navaids: 'navaids.csv' });
const SOURCE_DATE_FILE = 'SOURCE_DATE';

const NAME_MAX = 48;
const CITY_MAX = 32;
const DESCRIPTION_MAX = 40;
const RAW_MAX = 8;

// Civil VHF (108–137 MHz) and military UHF (225–400 MHz).
const KEPT_BANDS_HZ = [[108_000_000, 137_000_000], [225_000_000, 400_000_000]];
// VOR family on 108–117.975 MHz, NDB family on 190–1750 kHz.
const VOR_KHZ = [108_000, 117_975];
const NDB_KHZ = [190, 1750];

// OurAirports' free-text `type` → the fixed vocabulary. Anything else is
// OTHER with its own label kept as `raw` (INFO/FIS is a flight information
// service, not an AFIS; VOLMET, A/A, MISC… say what they are themselves).
const CODE_ALIASES = Object.freeze({
  TWR: 'TWR', TOWER: 'TWR',
  GND: 'GND', GROUND: 'GND',
  APP: 'APP', APPROACH: 'APP', ARR: 'APP', 'APP/DEP': 'APP', 'RAD/APP': 'APP',
  DEP: 'DEP', DEPARTURE: 'DEP',
  ATIS: 'ATIS', 'D-ATIS': 'ATIS',
  DEL: 'DEL', CLD: 'DEL', CLNC: 'DEL', CLR: 'DEL', DELIVERY: 'DEL',
  CTAF: 'CTAF', ATF: 'CTAF', MF: 'CTAF',
  UNIC: 'UNIC', UNICOM: 'UNIC',
  AFIS: 'AFIS',
  'A/G': 'AG', AG: 'AG', RDO: 'AG', RADIO: 'AG',
  FSS: 'FSS', RCO: 'FSS',
  CNTR: 'CNTR', CTR: 'CNTR', ACC: 'CNTR', ARTC: 'CNTR', CENTER: 'CNTR', CENTRE: 'CNTR',
  OPS: 'OPS',
});

const clip = (text, max) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const chars = Array.from(t);
  return chars.length <= max ? t : `${chars.slice(0, max - 1).join('').trimEnd()}…`;
};
const round3 = x => Math.round(x * 1000) / 1000 + 0;
// A longitude that rounds to 180 is the antimeridian: stored as -180, so it
// lies inside the tile tileId() puts it in.
const roundLon = x => {
  const lon = round3(x);
  return lon === 180 ? -180 : lon;
};

// The columns the transform reads; a CSV without one of them is refused
// rather than read as empty fields.
const REQUIRED_HEADERS = Object.freeze({
  airports: ['id', 'ident', 'type', 'name', 'latitude_deg', 'longitude_deg', 'iso_country', 'municipality', 'icao_code', 'iata_code'],
  frequencies: ['airport_ref', 'type', 'description', 'frequency_mhz'],
  navaids: ['ident', 'name', 'type', 'frequency_khz', 'latitude_deg', 'longitude_deg', 'iso_country'],
});
function rowsOf(text, file) {
  const [header = [], ...rows] = parseCsv(text);
  const missing = REQUIRED_HEADERS[file].filter(h => !header.includes(h));
  if (missing.length) throw new Error(`${CSV_FILES[file]}: missing header ${missing.join(', ')}`);
  return rows.map(fields => Object.fromEntries(header.map((h, k) => [h, fields[k] ?? ''])));
}

/** Minimum sizes of a real OurAirports build (--check; --fixture skips them). */
export const MINIMUMS = Object.freeze({ airports: 5000, navaids: 5000 });
const num = text => (text === '' || text == null ? NaN : Number(text));
const byString = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const ICAO_LIKE = /^[A-Z]{4}$/;
const IATA_LIKE = /^[A-Z0-9]{3}$/;

function frequencyCode(rawType) {
  const raw = String(rawType ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
  const code = CODE_ALIASES[raw] ?? 'OTHER';
  return { code, raw: code === raw ? '' : clip(raw, RAW_MAX) };
}

// A description that only repeats the type ("TWR", "APP") says nothing:
// stored empty. Same for a municipality the name already carries.
const plain = text => String(text ?? '').normalize('NFD').replace(/\p{M}+/gu, '').replace(/[^\p{L}\p{N}]+/gu, '').toUpperCase();
function usefulDescription(description, rawType, code) {
  const d = plain(description);
  return d === '' || d === plain(rawType) || d === plain(code) ? '' : clip(description, DESCRIPTION_MAX);
}
function usefulCity(city, name) {
  const c = plain(city);
  return c !== '' && plain(name).includes(c) ? '' : clip(city, CITY_MAX);
}

function inKeptBand(hz) {
  return KEPT_BANDS_HZ.some(([lo, hi]) => hz >= lo && hz <= hi);
}

/**
 * The transform, in memory: CSV texts → the files to write.
 * @param {{ airports: string, frequencies: string, navaids: string }} csv
 * @param {{ sourceDate: string }} options
 * @returns {{ files: { name: string, text: string }[], stats: object }}
 */
export function buildAviationData(csv, { sourceDate }) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate ?? '')) throw new Error(`source date ${sourceDate} is not YYYY-MM-DD`);
  const typeRank = Object.fromEntries(AIRPORT_TYPES.map((t, i) => [t, i]));
  const codeRank = Object.fromEntries(FREQUENCY_CODES.map((c, i) => [c, i]));

  const airportsById = new Map();
  for (const row of rowsOf(csv.airports, 'airports')) {
    if (!(row.type in typeRank)) continue;
    const lat = num(row.latitude_deg);
    const lon = num(row.longitude_deg);
    const ident = String(row.ident ?? '').trim().toUpperCase();
    if (!ident || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const iata = String(row.iata_code ?? '').trim().toUpperCase();
    const icao = String(row.icao_code ?? '').trim().toUpperCase();
    airportsById.set(String(row.id), {
      ident,
      icao: ICAO_LIKE.test(icao) && icao !== ident ? icao : '',
      iata: IATA_LIKE.test(iata) ? iata : '',
      name: clip(row.name, NAME_MAX),
      city: usefulCity(row.municipality, row.name),
      country: String(row.iso_country ?? '').trim().toUpperCase().slice(0, 2),
      lat: round3(lat),
      lon: roundLon(lon),
      type: row.type,
      freqs: [],
      seen: new Set(),
    });
  }

  for (const row of rowsOf(csv.frequencies, 'frequencies')) {
    const airport = airportsById.get(String(row.airport_ref));
    if (!airport) continue;
    const channel = normaliseChannel(row.frequency_mhz);
    const conv = channel && channelToHz(channel);
    if (!conv || !inKeptBand(conv.hz)) continue;
    const { code, raw } = frequencyCode(row.type);
    const key = `${channel}|${code}|${raw}`;
    if (airport.seen.has(key)) continue;
    airport.seen.add(key);
    airport.freqs.push({ channel, hz: conv.hz, code, raw, description: usefulDescription(row.description, row.type, code) });
  }

  const tiles = new Map();
  const tileOf = id => {
    if (!tiles.has(id)) tiles.set(id, { airports: [], navaids: [] });
    return tiles.get(id);
  };
  for (const a of airportsById.values()) {
    if (a.freqs.length === 0) continue;
    a.freqs.sort((x, y) => codeRank[x.code] - codeRank[y.code] || x.hz - y.hz || byString(x.raw, y.raw) || byString(x.description, y.description));
    tileOf(tileId(a.lat, a.lon)).airports.push(a);
  }

  for (const row of rowsOf(csv.navaids, 'navaids')) {
    const type = String(row.type ?? '').trim().toUpperCase();
    if (!NAVAID_TYPES.includes(type)) continue;
    const khz = num(row.frequency_khz);
    const [lo, hi] = type.startsWith('NDB') ? NDB_KHZ : VOR_KHZ;
    if (!Number.isFinite(khz) || khz < lo || khz > hi) continue;
    const lat = num(row.latitude_deg);
    const lon = num(row.longitude_deg);
    const ident = String(row.ident ?? '').trim().toUpperCase();
    if (!ident || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    const navaid = {
      ident, name: clip(row.name, NAME_MAX), type, khz: Math.round(khz),
      lat: round3(lat), lon: roundLon(lon), country: String(row.iso_country ?? '').trim().toUpperCase().slice(0, 2),
    };
    tileOf(tileId(navaid.lat, navaid.lon)).navaids.push(navaid);
  }

  const ids = [...tiles.keys()].sort(byString);
  const files = [];
  const infos = [];
  const columnar = [];
  const stats = { airports: 0, frequencies: 0, navaids: 0, tiles: [] };
  for (const id of ids) {
    const t = tiles.get(id);
    t.airports.sort((x, y) => byString(x.ident, y.ident));
    t.navaids.sort((x, y) => byString(x.ident, y.ident) || x.khz - y.khz || x.lat - y.lat || x.lon - y.lon || byString(x.name, y.name));
    const tile = {
      schema: SCHEMA,
      id,
      bbox: tileBbox(id),
      airports: Object.fromEntries(COLUMNS.airports.map(c => [c, []])),
      frequencies: Object.fromEntries(COLUMNS.frequencies.map(c => [c, []])),
      navaids: Object.fromEntries(COLUMNS.navaids.map(c => [c, []])),
    };
    let freqCount = 0;
    let prevIdent = null;
    for (const a of t.airports) {
      if (a.ident === prevIdent) continue; // OurAirports idents are unique; a repeat is dropped, never merged.
      prevIdent = a.ident;
      const row = { ...a, type: TYPE_LETTERS[a.type], freqs: a.freqs.length };
      for (const c of COLUMNS.airports) tile.airports[c].push(row[c]);
      for (const f of a.freqs) for (const c of COLUMNS.frequencies) tile.frequencies[c].push(f[c]);
      freqCount += a.freqs.length;
    }
    columnar.push(tile);
    for (const n of t.navaids) for (const c of COLUMNS.navaids) tile.navaids[c].push(n[c]);
    const text = `${JSON.stringify(tile)}\n`;
    files.push({ name: `${id}.json`, text });
    const info = { id, bbox: tile.bbox, airports: tile.airports.ident.length, frequencies: freqCount, navaids: tile.navaids.ident.length };
    infos.push(info);
    stats.airports += info.airports;
    stats.frequencies += info.frequencies;
    stats.navaids += info.navaids;
  }
  const index = {
    schema: SCHEMA,
    sourceDate,
    source: 'OurAirports',
    licence: 'Unlicense (public domain)',
    tileLatDeg: TILE_LAT_DEG,
    tileLonDeg: TILE_LON_DEG,
    tiles: infos,
    // Grouped by tile (`{ t40_0: 'BER CPH EDDB …' }`): a quarter smaller
    // gzipped than one entry per code. loadIndex() expands it.
    codes: groupCodes(claimCodes(columnar)),
  };
  files.unshift({ name: 'index.json', text: `${JSON.stringify(index)}\n` });
  stats.tiles = infos.length;
  return { files, stats };
}

function groupCodes(codes) {
  const byTile = new Map();
  for (const [code, id] of codes) {
    if (!byTile.has(id)) byTile.set(id, []);
    byTile.get(id).push(code);
  }
  return Object.fromEntries([...byTile.keys()].sort(byString).map(id => [id, byTile.get(id).sort(byString).join(' ')]));
}

/**
 * Validates a data directory. Needs no CSV.
 * @returns {{ errors: string[], sizes: { name: string, raw: number, gzip: number }[] }}
 */
export function checkAviationData(dir, { minimums = MINIMUMS } = {}) {
  const errors = [];
  const sizes = [];
  const fail = message => errors.push(message);
  const indexPath = path.join(dir, 'index.json');
  if (!existsSync(indexPath)) return { errors: [`${indexPath}: missing`], sizes };
  let index;
  try {
    index = JSON.parse(readFileSync(indexPath, 'utf8'));
  } catch (error) {
    return { errors: [`index.json: not JSON (${error.message})`], sizes };
  }
  if (index.schema !== SCHEMA) fail(`index.json: schema ${index.schema} is not ${SCHEMA}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(index.sourceDate ?? '')) fail(`index.json: sourceDate ${index.sourceDate} is not YYYY-MM-DD`);
  const tiles = Array.isArray(index.tiles) ? index.tiles : [];
  if (!Array.isArray(index.tiles)) fail('index.json: no tile list');
  else if (tiles.length === 0) fail('index.json: empty dataset, no tiles listed');
  const loaded = [];
  const listed = new Set();
  tiles.forEach((info, i) => {
    if (i > 0 && byString(tiles[i - 1].id, info.id) >= 0) fail(`index.json: tiles not sorted or duplicate at ${info.id}`);
    listed.add(info.id);
    const bbox = tileBbox(info.id);
    if (!bbox) fail(`index.json: bad tile id ${info.id}`);
    else if (JSON.stringify(bbox) !== JSON.stringify(info.bbox)) fail(`index.json: ${info.id} bbox ${JSON.stringify(info.bbox)} is not ${JSON.stringify(bbox)}`);
  });
  const present = readdirSync(dir).filter(name => statSync(path.join(dir, name)).isFile());
  for (const name of present) {
    if (name === 'index.json') continue;
    const id = name.replace(/\.json$/, '');
    if (!listed.has(id)) fail(`${name}: not listed in index.json (tile ${id})`);
  }
  const codeRank = new Set(FREQUENCY_CODES);
  const letters = new Set(Object.values(TYPE_LETTERS));
  for (const info of tiles) {
    const file = path.join(dir, `${info.id}.json`);
    if (!existsSync(file)) {
      fail(`${info.id}.json: listed in index.json but missing (tile ${info.id})`);
      continue;
    }
    let tile;
    try {
      tile = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      fail(`${info.id}.json: not JSON (${error.message})`);
      continue;
    }
    const where = `${info.id}.json`;
    if (tile.schema !== SCHEMA) fail(`${where}: schema ${tile.schema} is not ${SCHEMA}`);
    if (tile.id !== info.id) fail(`${where}: id ${tile.id} is not ${info.id}`);
    if (JSON.stringify(tile.bbox) !== JSON.stringify(info.bbox)) fail(`${where}: bbox differs from index.json`);
    let ok = true;
    for (const table of Object.keys(COLUMNS)) {
      const cols = tile[table];
      if (!cols || JSON.stringify(Object.keys(cols)) !== JSON.stringify(COLUMNS[table])) {
        fail(`${where}: ${table} columns are not ${COLUMNS[table].join(', ')}`);
        ok = false;
        continue;
      }
      const lengths = new Set(COLUMNS[table].map(c => (Array.isArray(cols[c]) ? cols[c].length : -1)));
      if (lengths.size !== 1 || lengths.has(-1)) {
        fail(`${where}: ${table} columns differ in length`);
        ok = false;
      }
    }
    if (!ok) continue;
    const a = tile.airports;
    const f = tile.frequencies;
    const n = tile.navaids;
    const [south, west, north, east] = info.bbox;
    const inside = (lat, lon) => lat >= south && lat <= north && lon >= west && lon <= east;
    for (let i = 0; i < a.ident.length; i += 1) {
      if (i > 0) {
        const order = byString(a.ident[i - 1], a.ident[i]);
        if (order === 0) fail(`${where}: duplicate airport ${a.ident[i]}`);
        else if (order > 0) fail(`${where}: airports not sorted at ${a.ident[i]}`);
      }
      if (!isCoord(a.lat[i], 90) || !isCoord(a.lon[i], 180)) fail(`${where}: airport ${a.ident[i]} has a coordinate that is not a number in range`);
      if (typeof a.icao[i] !== 'string' || (a.icao[i] !== '' && (!/^[A-Z]{4}$/.test(a.icao[i]) || a.icao[i] === a.ident[i]))) fail(`${where}: airport ${a.ident[i]} has ICAO ${a.icao[i]}`);
      if (!letters.has(a.type[i])) fail(`${where}: airport ${a.ident[i]} has type ${a.type[i]}`);
      if (!inside(a.lat[i], a.lon[i])) fail(`${where}: airport ${a.ident[i]} lies outside the tile`);
      if (!(a.freqs[i] > 0)) fail(`${where}: airport ${a.ident[i]} has no frequency`);
      if (Array.from(a.name[i]).length > NAME_MAX || Array.from(a.city[i]).length > CITY_MAX) fail(`${where}: airport ${a.ident[i]} has a field over its length`);
    }
    const freqTotal = a.freqs.reduce((s, x) => s + x, 0);
    if (freqTotal !== f.channel.length) fail(`${where}: airport frequency counts add up to ${freqTotal}, not ${f.channel.length}`);
    for (let k = 0; k < f.channel.length; k += 1) {
      const conv = channelToHz(f.channel[k]);
      if (!conv || !inKeptBand(conv.hz)) fail(`${where}: frequency ${f.channel[k]} is not a kept frequency`);
      if (!codeRank.has(f.code[k])) fail(`${where}: frequency code ${f.code[k]} is not in the vocabulary`);
      if (Array.from(f.raw[k]).length > RAW_MAX || Array.from(f.description[k]).length > DESCRIPTION_MAX) fail(`${where}: frequency ${f.channel[k]} has a field over its length`);
    }
    for (let i = 0; i < n.ident.length; i += 1) {
      if (i > 0 && byString(n.ident[i - 1], n.ident[i]) > 0) fail(`${where}: navaids not sorted at ${n.ident[i]}`);
      if (!NAVAID_TYPES.includes(n.type[i])) fail(`${where}: navaid ${n.ident[i]} has type ${n.type[i]}`);
      if (!isCoord(n.lat[i], 90) || !isCoord(n.lon[i], 180)) fail(`${where}: navaid ${n.ident[i]} has a coordinate that is not a number in range`);
      if (!inside(n.lat[i], n.lon[i])) fail(`${where}: navaid ${n.ident[i]} lies outside the tile`);
      const [lo, hi] = String(n.type[i]).startsWith('NDB') ? NDB_KHZ : VOR_KHZ;
      if (!Number.isInteger(n.khz[i]) || n.khz[i] < lo || n.khz[i] > hi) fail(`${where}: navaid ${n.ident[i]} frequency ${JSON.stringify(n.khz[i])} kHz is not a number in ${lo}–${hi}`);
    }
    if (info.airports !== a.ident.length) fail(`${where}: airport count ${a.ident.length} is not the index's ${info.airports}`);
    if (info.frequencies !== f.channel.length) fail(`${where}: frequency count ${f.channel.length} is not the index's ${info.frequencies}`);
    if (info.navaids !== n.ident.length) fail(`${where}: navaid count ${n.ident.length} is not the index's ${info.navaids}`);
    if (a.ident.length + n.ident.length === 0) fail(`${where}: empty tile`);
    loaded.push(tile);
  }
  // Every code resolves to the airport that claims it, in the tile it names,
  // and every claimable code is listed: the index is exactly what the tiles say.
  const expected = claimCodes(loaded);
  const listedCodes = new Map();
  const seenCodes = new Set();
  for (const [id, list] of Object.entries(index.codes ?? {})) {
    if (!listed.has(id)) fail(`index.json: codes name unlisted tile ${id}`);
    const codes = typeof list === 'string' ? list.split(' ') : [];
    codes.forEach((code, i) => {
      if (!/^[A-Z0-9]{3,4}$/.test(code)) fail(`index.json: bad code ${code} in ${id}`);
      if (i > 0 && byString(codes[i - 1], code) >= 0) fail(`index.json: codes of ${id} not sorted at ${code}`);
      if (seenCodes.has(code)) fail(`index.json: duplicate code ${code}`);
      seenCodes.add(code);
      listedCodes.set(code, id);
    });
  }
  if (loaded.length === tiles.length) {
    for (const [code, id] of listedCodes) {
      if (!expected.has(code)) fail(`index.json: code ${code} resolves to no airport (listed in ${id})`);
      else if (expected.get(code) !== id) fail(`index.json: code ${code} is listed in ${id} but belongs to ${expected.get(code)}`);
    }
    for (const [code, id] of expected) if (!listedCodes.has(code)) fail(`index.json: code ${code} of tile ${id} is missing`);
  }
  const counts = countAll(tiles);
  if (counts.airports < minimums.airports) fail(`all files: ${counts.airports} airports; a real build has at least ${minimums.airports} airports`);
  if (counts.navaids < minimums.navaids) fail(`all files: ${counts.navaids} navaids; a real build has at least ${minimums.navaids} navaids`);
  let totalRaw = 0;
  let totalGzip = 0;
  for (const name of present.sort(byString)) {
    const bytes = readFileSync(path.join(dir, name));
    const gzip = gzipSync(bytes, { level: 9 }).length;
    sizes.push({ name, raw: bytes.length, gzip });
    totalRaw += bytes.length;
    totalGzip += gzip;
    const budget = name === 'index.json' ? BUDGETS.indexGzip : BUDGETS.tileGzip;
    if (gzip > budget) fail(`${name}: ${gzip} B gzip is over the ${budget} B budget`);
  }
  if (totalGzip > BUDGETS.totalGzip) fail(`all files: ${totalGzip} B gzip is over the ${BUDGETS.totalGzip} B budget`);
  if (totalRaw > BUDGETS.totalRaw) fail(`all files: ${totalRaw} B raw is over the ${BUDGETS.totalRaw} B budget`);
  return { errors, sizes, totals: { raw: totalRaw, gzip: totalGzip, tiles: tiles.length, ...countAll(tiles) } };
}

function isCoord(x, max) {
  return typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= max;
}

function countAll(tiles) {
  return tiles.reduce((s, t) => ({ airports: s.airports + t.airports, frequencies: s.frequencies + t.frequencies, navaids: s.navaids + t.navaids }), { airports: 0, frequencies: 0, navaids: 0 });
}

async function download(dir) {
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} is not empty: download into a new, empty directory`);
  mkdirSync(dir, { recursive: true });
  for (const name of Object.values(CSV_FILES)) {
    const response = await fetch(`${SOURCE_URL}${name}`);
    if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
    const text = await response.text();
    writeFileSync(path.join(dir, name), text);
    process.stdout.write(`${name}: ${text.length} bytes\n`);
  }
  writeFileSync(path.join(dir, SOURCE_DATE_FILE), `${new Date().toISOString().slice(0, 10)}\n`);
}

function sourceDateFor(dir, given) {
  if (given) return given;
  const file = path.join(dir, SOURCE_DATE_FILE);
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  return statSync(path.join(dir, CSV_FILES.airports)).mtime.toISOString().slice(0, 10);
}

function build(from, out, date) {
  const csv = Object.fromEntries(Object.entries(CSV_FILES).map(([k, name]) => [k, readFileSync(path.join(from, name), 'utf8')]));
  const { files, stats } = buildAviationData(csv, { sourceDate: sourceDateFor(from, date) });
  if (existsSync(out)) {
    for (const name of readdirSync(out)) if (/^(index|t-?\d+_-?\d+)\.json$/.test(name)) rmSync(path.join(out, name));
  }
  mkdirSync(out, { recursive: true });
  for (const f of files) writeFileSync(path.join(out, f.name), f.text);
  process.stdout.write(`aviation data written to ${out}: ${stats.tiles} tiles, ${stats.airports} airports, ${stats.frequencies} frequencies, ${stats.navaids} navaids\n`);
}

function check(out, verbose, fixture) {
  const { errors, sizes, totals } = checkAviationData(out, fixture ? { minimums: { airports: 0, navaids: 0 } } : undefined);
  if (verbose) for (const s of sizes) process.stdout.write(`${s.name}\t${s.raw}\t${s.gzip}\n`);
  if (errors.length) {
    for (const e of errors) process.stderr.write(`${e}\n`);
    return 1;
  }
  process.stdout.write(`aviation data OK: ${totals.tiles} tiles, ${totals.airports} airports, ${totals.frequencies} frequencies, ${totals.navaids} navaids; ${(totals.gzip / 1024).toFixed(1)} KiB gzip, ${(totals.raw / 1024).toFixed(1)} KiB raw\n`);
  return 0;
}

async function main(argv) {
  const arg = name => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const out = path.resolve(arg('--out') ?? DEFAULT_OUT);
  if (argv.includes('--download')) {
    await download(path.resolve(arg('--download')));
    return 0;
  }
  if (argv.includes('--from')) {
    build(path.resolve(arg('--from')), out, arg('--date'));
    return 0;
  }
  if (argv.includes('--check')) return check(out, argv.includes('--verbose'), argv.includes('--fixture'));
  process.stderr.write('usage: build-aviation-data.mjs --download DIR | --from DIR [--out DIR] [--date YYYY-MM-DD] | --check [--out DIR] [--verbose]\n');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  });
}
