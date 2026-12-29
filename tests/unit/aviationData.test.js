// App code (not a port).
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAviationData } from '../../scripts/build-aviation-data.mjs';
import { BUDGETS } from '@/sdr/aviation/tiles.js';

const ROOT = path.resolve(__dirname, '../..');
const SCRIPT = path.join(ROOT, 'scripts/build-aviation-data.mjs');
const FIXTURE = path.join(ROOT, 'tests/fixtures/ourairports');
const COMMITTED = path.join(ROOT, 'public/data/aviation/v1');

const run = args => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });
const readJson = (dir, name) => JSON.parse(readFileSync(path.join(dir, name), 'utf8'));
const listFiles = dir => readdirSync(dir).sort();

let temp;
let outA;
let outB;
beforeAll(() => {
  temp = mkdtempSync(path.join(tmpdir(), 'aviation-'));
  outA = path.join(temp, 'a');
  outB = path.join(temp, 'b');
  for (const out of [outA, outB]) {
    execFileSync(process.execPath, [SCRIPT, '--from', FIXTURE, '--out', out, '--date', '2026-10-24'], { encoding: 'utf8' });
  }
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));

describe('build-aviation-data on the fixture', () => {
  it('writes the same bytes on two runs', () => {
    expect(listFiles(outA)).toEqual(listFiles(outB));
    for (const name of listFiles(outA)) {
      expect(readFileSync(path.join(outA, name), 'utf8'), name).toBe(readFileSync(path.join(outB, name), 'utf8'));
    }
  });

  it('writes the index and one file per listed tile', () => {
    const index = readJson(outA, 'index.json');
    expect(index.schema).toBe(1);
    expect(index.sourceDate).toBe('2026-10-24');
    expect(listFiles(outA)).toEqual(['index.json', ...index.tiles.map(t => `${t.id}.json`)].sort());
  });

  it('keeps exactly the airports with a kept frequency, of the kept types, not closed', () => {
    const index = readJson(outA, 'index.json');
    const idents = index.tiles.flatMap(t => readJson(outA, `${t.id}.json`).airports.ident).sort();
    expect(idents).toEqual([
      'EDDB', 'EDDM', 'EGKK', 'EGLL', 'EGSS', 'EIDW', 'EKCH', 'EPBC', 'EPGD', 'EPKK', 'EPKT', 'EPLL', 'EPMO',
      'EPPO', 'EPRZ', 'EPSN', 'EPWA', 'EPWR', 'EPXI', 'KLAX', 'KSAN', 'KSFO', 'LKPR', 'NFFN', 'NSFA', 'PALH', 'PL-0099',
      'PL-0300',
    ]);
    // Dropped: closed EPXC, EPNF (no frequency), the balloonport, EPHF (HF only).
    const total = index.tiles.reduce((n, t) => n + t.airports, 0);
    expect(total).toBe(28);
  });

  it('keeps civil VHF and military UHF frequencies once each, drops HF and duplicates', () => {
    const index = readJson(outA, 'index.json');
    expect(index.tiles.reduce((n, t) => n + t.frequencies, 0)).toBe(37);
    const tile = readJson(outA, 't40_0.json');
    const at = ident => {
      const i = tile.airports.ident.indexOf(ident);
      const start = tile.airports.freqs.slice(0, i).reduce((a, b) => a + b, 0);
      const n = tile.airports.freqs[i];
      return tile.frequencies.channel.slice(start, start + n).map((ch, k) => `${tile.frequencies.code[start + k]} ${ch} ${tile.frequencies.raw[start + k]}`);
    };
    expect(at('EPWA')).toEqual([
      'TWR 118.305 ', 'GND 121.905 ', 'APP 128.805 ', 'ATIS 120.455 ', 'DEL 121.605 CLD',
      // "INF" is Warszawa INFORMATION (FIS), not an AFIS: kept as OTHER with its own label.
      'OTHER 118.775 INF', 'OTHER 127.600 VOLMET', 'OTHER 131.120 SECRET',
    ]);
    expect(at('EPSN')).toEqual(['TWR 122.100 ', 'TWR 257.800 ']);
    expect(at('EPBC')).toEqual(['AG 119.000 A/G']);
  });

  it('keeps the airport fields, trimmed and rounded', () => {
    const tile = readJson(outA, 't40_0.json');
    const i = tile.airports.ident.indexOf('PL-0099');
    expect(tile.airports.name[i]).toBe('Szpital "Bródno" Heliport');
    expect(tile.airports.type[i]).toBe('H');
    const w = tile.airports.ident.indexOf('EPWA');
    expect([tile.airports.iata[w], tile.airports.city[w], tile.airports.country[w], tile.airports.lat[w], tile.airports.lon[w]])
      .toEqual(['WAW', '', 'PL', 52.166, 20.967]); // "Warsaw" is already in the name
    const r = tile.airports.ident.indexOf('EPRZ');
    expect(tile.airports.city[r]).toBe(''); // "Rzeszów" is in "Rzeszów-Jasionka Airport"
    const m = tile.airports.ident.indexOf('EPMO');
    expect(tile.airports.city[m]).toBe('Nowy Dwór Mazowiecki');
    const k = tile.airports.ident.indexOf('EPKT');
    expect(tile.airports.name[k].length).toBeLessThanOrEqual(48);
    const gb = readJson(outA, 't40_-30.json');
    expect(gb.airports.city[gb.airports.ident.indexOf('EGKK')]).toBe('London, Crawley');
  });

  it('keeps VOR, VOR-DME, VORTAC, NDB and NDB-DME with a plausible frequency, nothing else', () => {
    const index = readJson(outA, 'index.json');
    const navs = index.tiles.flatMap(t => {
      const n = readJson(outA, `${t.id}.json`).navaids;
      return n.ident.map((id, i) => `${id} ${n.type[i]} ${n.khz[i]}`);
    }).sort();
    expect(navs).toEqual(['BAL VORTAC 112800', 'FAR NDB 500', 'LON VOR-DME 113600', 'MOD NDB-DME 420', 'OKE VOR 113450', 'WA NDB 373', 'WAR VOR-DME 114900']);
  });

  it('stores every table as columns of equal length, rows sorted', () => {
    const index = readJson(outA, 'index.json');
    for (const info of index.tiles) {
      const tile = readJson(outA, `${info.id}.json`);
      expect(Object.keys(tile).sort()).toEqual(['airports', 'bbox', 'frequencies', 'id', 'navaids', 'schema']);
      for (const table of ['airports', 'frequencies', 'navaids']) {
        const lengths = new Set(Object.values(tile[table]).map(col => col.length));
        expect(lengths.size, `${info.id} ${table}`).toBe(1);
      }
      const idents = tile.airports.ident;
      expect(idents, info.id).toEqual([...idents].sort());
      expect(new Set(idents).size).toBe(idents.length);
      expect(tile.airports.freqs.reduce((a, b) => a + b, 0)).toBe(tile.frequencies.channel.length);
    }
  });

  it('indexes ICAO and IATA codes to their tile', () => {
    const index = readJson(outA, 'index.json');
    // Grouped by tile, sorted; loadIndex() expands it to code → tile id.
    expect(index.codes['t40_0'].split(' ')).toEqual(expect.arrayContaining(['EPWA', 'WAW', 'EPKK', 'KRK']));
    expect(index.codes['t-20_-180']).toBe('APW NSFA');
    // An ICAO code that differs from the ident is a sparse column; the IATA
    // code WAW, shared with a heliport, stays with the larger airport.
    const tile = readJson(outA, 't40_0.json');
    expect(tile.airports.icao[tile.airports.ident.indexOf('EPXI')]).toBe('EPXJ');
    expect(tile.airports.icao[tile.airports.ident.indexOf('EPWA')]).toBe('');
    expect(index.codes['t40_0'].split(' ')).toContain('EPXJ');
    expect(tile.airports.iata[tile.airports.ident.indexOf('PL-0300')]).toBe('WAW');
    for (const list of Object.values(index.codes)) expect(list.split(' ')).toEqual([...list.split(' ')].sort());
  });

  it('passes its own --check', () => {
    const result = run(['--check', '--fixture', '--out', outA]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

describe('--check', () => {
  it('is green on the committed data', () => {
    const result = run(['--check']);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/aviation data OK/);
  });

  const corrupt = (label, mutate, message) => it(`is red on a copy with ${label}`, () => {
    const dir = path.join(temp, `bad-${label.replace(/\W+/g, '-')}`);
    cpSync(outA, dir, { recursive: true });
    mutate(dir);
    const result = run(['--check', '--fixture', '--out', dir]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(message);
  });

  corrupt('a missing tile file', dir => unlinkSync(path.join(dir, 't40_0.json')), /t40_0/);
  corrupt('an unlisted tile file', dir => writeFileSync(path.join(dir, 't0_0.json'), '{}'), /t0_0/);
  corrupt('unsorted airports', dir => {
    const file = path.join(dir, 't40_0.json');
    const tile = JSON.parse(readFileSync(file, 'utf8'));
    tile.airports.ident.reverse();
    writeFileSync(file, JSON.stringify(tile));
  }, /sorted/);
  corrupt('a duplicate airport', dir => {
    const file = path.join(dir, 't40_-30.json');
    const tile = JSON.parse(readFileSync(file, 'utf8'));
    tile.airports.ident[1] = tile.airports.ident[0];
    writeFileSync(file, JSON.stringify(tile));
  }, /duplicate|sorted/);
  corrupt('another schema', dir => {
    const file = path.join(dir, 'index.json');
    const index = JSON.parse(readFileSync(file, 'utf8'));
    index.schema = 2;
    writeFileSync(file, JSON.stringify(index));
  }, /schema/);
  corrupt('columns of different lengths', dir => {
    const file = path.join(dir, 't40_0.json');
    const tile = JSON.parse(readFileSync(file, 'utf8'));
    tile.frequencies.code.pop();
    writeFileSync(file, JSON.stringify(tile));
  }, /length/);
  corrupt('a code listed twice', dir => {
    const file = path.join(dir, 'index.json');
    const index = JSON.parse(readFileSync(file, 'utf8'));
    index.codes['t40_-30'] += ' WAW';
    writeFileSync(file, JSON.stringify(index));
  }, /duplicate code WAW|not sorted/);
  const editJson = (dir, name, edit) => {
    const file = path.join(dir, name);
    const json = JSON.parse(readFileSync(file, 'utf8'));
    edit(json);
    writeFileSync(file, JSON.stringify(json));
  };
  corrupt('a code moved to another tile', dir => editJson(dir, 'index.json', index => {
    index.codes['t40_0'] = index.codes['t40_0'].split(' ').filter(c => c !== 'KRK').join(' ');
    index.codes['t40_-30'] = [...index.codes['t40_-30'].split(' '), 'KRK'].sort().join(' ');
  }), /KRK/);
  corrupt('a code removed', dir => editJson(dir, 'index.json', index => {
    index.codes['t40_0'] = index.codes['t40_0'].split(' ').filter(c => c !== 'EPXJ').join(' ');
  }), /EPXJ/);
  corrupt('a navaid frequency out of range', dir => editJson(dir, 't40_0.json', tile => {
    tile.navaids.khz[tile.navaids.ident.indexOf('WA')] = 108_000;
  }), /navaid WA/);
  corrupt('a navaid frequency that is not a number', dir => editJson(dir, 't40_0.json', tile => {
    tile.navaids.khz[tile.navaids.ident.indexOf('WAR')] = '114900';
  }), /navaid WAR/);
  corrupt('a latitude written as a string', dir => editJson(dir, 't40_0.json', tile => {
    tile.airports.lat[0] = String(tile.airports.lat[0]);
  }), /EDDB/);
  corrupt('a navaid longitude written as a string', dir => editJson(dir, 't40_0.json', tile => {
    tile.navaids.lon[0] = String(tile.navaids.lon[0]);
  }), /navaid/);
  corrupt('an empty dataset', dir => {
    for (const name of readdirSync(dir)) if (name !== 'index.json') unlinkSync(path.join(dir, name));
    editJson(dir, 'index.json', index => { index.tiles = []; index.codes = {}; });
  }, /empty|no tile/i);
  corrupt('counts that disagree with the index', dir => {
    const file = path.join(dir, 'index.json');
    const index = JSON.parse(readFileSync(file, 'utf8'));
    index.tiles[0].airports += 1;
    writeFileSync(file, JSON.stringify(index));
  }, /count/);
});

describe('--check minimums and build-side refusals', () => {
  it('asks for at least 5000 airports and 5000 navaids unless told the data is a fixture', () => {
    const result = run(['--check', '--out', outA]);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/at least 5000 airports/);
    expect(result.stderr).toMatch(/at least 5000 navaids/);
  });

  const csv = () => ({
    airports: readFileSync(path.join(FIXTURE, 'airports.csv'), 'utf8'),
    frequencies: readFileSync(path.join(FIXTURE, 'airport-frequencies.csv'), 'utf8'),
    navaids: readFileSync(path.join(FIXTURE, 'navaids.csv'), 'utf8'),
  });

  it.each([
    ['airports', 'latitude_deg'],
    ['frequencies', 'frequency_mhz'],
    ['navaids', 'frequency_khz'],
  ])('refuses %s.csv without its %s header', (file, header) => {
    const input = csv();
    input[file] = input[file].replace(`"${header}"`, '"renamed"');
    expect(() => buildAviationData(input, { sourceDate: '2026-10-24' })).toThrow(new RegExp(header));
  });

  it('exits non-zero on the command line when a header is missing', () => {
    const dir = path.join(temp, 'bad-csv');
    cpSync(FIXTURE, dir, { recursive: true });
    const file = path.join(dir, 'navaids.csv');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"ident"', '"id2"'));
    const result = run(['--from', dir, '--out', path.join(temp, 'bad-csv-out'), '--date', '2026-10-24']);
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/ident/);
  });

  it('wraps a longitude that rounds to 180 onto -180, inside its tile', () => {
    const input = csv();
    input.airports += '9001,"NZZZ","small_airport","Dateline Field",-16.5,179.9996,10,"OC","FJ","FJ-N","Dateline","no","NZZZ",,"NZZZ",,,,\n';
    input.frequencies += '9002,9001,"NZZZ","CTAF","Dateline",118.3\r\n';
    const { files } = buildAviationData(input, { sourceDate: '2026-10-24' });
    const tile = JSON.parse(files.find(f => f.name === 't-20_-180.json').text);
    expect(tile.airports.lon[tile.airports.ident.indexOf('NZZZ')]).toBe(-180);
    const dir = path.join(temp, 'dateline');
    for (const f of files) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, f.name), f.text);
    }
    const result = run(['--check', '--fixture', '--out', dir]);
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});

describe('committed data sizes (budgets)', () => {
  it('keeps the index, each tile and the total within budget', () => {
    const names = listFiles(COMMITTED);
    let raw = 0;
    let gz = 0;
    for (const name of names) {
      const bytes = readFileSync(path.join(COMMITTED, name));
      const size = gzipSync(bytes, { level: 9 }).length;
      raw += bytes.length;
      gz += size;
      expect(size, name).toBeLessThanOrEqual(name === 'index.json' ? BUDGETS.indexGzip : BUDGETS.tileGzip);
    }
    expect(gz).toBeLessThanOrEqual(BUDGETS.totalGzip);
    expect(raw).toBeLessThanOrEqual(BUDGETS.totalRaw);
  });
});
