// App code (not a port). FT8 and FT4 on the map: who a locator belongs to,
// one point per call, the limits, and the adapters' view.
import { describe, expect, it } from 'vitest';
import { FTX_MAX_STATIONS, FTX_STATION_AGE_MS, createFtxStations, ftxGridCentre, ftxStation } from '@/sdr/decoders/ftx/stations.js';
import { createDecoder as createFt8 } from '@/sdr/decoders/ft8/decoder.js';
import { createDecoder as createFt4 } from '@/sdr/decoders/ft4/decoder.js';

describe('ftxStation', () => {
  it.each([
    ['CQ SP5ABC KO02', 'SP5ABC', 'KO02'],
    ['CQ DX G4ABC IO91', 'G4ABC', 'IO91'],
    ['CQ 123 W1AW/R FN31', 'W1AW/R', 'FN31'],
    ['W9XYZ K1ABC FN42', 'K1ABC', 'FN42'],
    ['W9XYZ K1ABC R FN42', 'K1ABC', 'FN42'],
    ['<PJ4/W1X> K1ABC FN42', 'K1ABC', 'FN42'],
  ])('%s belongs to %s in %s', (text, call, grid) => {
    expect(ftxStation(text)).toEqual({ call, grid });
  });

  it.each(['K1ABC W9XYZ RR73', 'K1ABC W9XYZ -08', 'K1ABC W9XYZ R-08', 'K1ABC W9XYZ 73', 'CQ PJ4/K1ABC', 'TNX BOB 73', '0123456789ABCDEF42'])('%s places nobody', text => {
    expect(ftxStation(text)).toBeNull();
  });

  it('a locator means the centre of its square', () => {
    expect(ftxGridCentre('KO02')).toEqual({ lat: 52.5, lon: 21 });
    expect(ftxGridCentre('FN42')).toEqual({ lat: 42.5, lon: -71 });
  });
});

describe('the stations', () => {
  it('one point per call, the latest locator wins, the newest last', () => {
    const s = createFtxStations();
    s.note('CQ SP5ABC KO02', 1000);
    s.note('CQ DL1XYZ JO62', 2000);
    s.note('CQ SP5ABC KO03', 3000);
    expect(s.view().points.map(p => [p.label, p.grid, p.atMs])).toEqual([['DL1XYZ', 'JO62', 2000], ['SP5ABC', 'KO03', 3000]]);
  });

  it('old stations leave and the count is capped', () => {
    const s = createFtxStations();
    s.note('CQ SP5ABC KO02', 0);
    s.note('CQ DL1XYZ JO62', FTX_STATION_AGE_MS + 1);
    expect(s.view().points.map(p => p.label)).toEqual(['DL1XYZ']);
    const many = createFtxStations();
    for (let i = 0; i < FTX_MAX_STATIONS + 20; i++) many.note(`CQ K${i}AAA FN42`, i);
    const { points } = many.view();
    expect(points).toHaveLength(FTX_MAX_STATIONS);
    expect(points.at(-1).label).toBe(`K${FTX_MAX_STATIONS + 19}AAA`);
  });
});

describe.each([['FT8', createFt8, 15_000, 500], ['FT4', createFt4, 7_500, 300]])('the %s adapter', (_, create, slotMs, dueMs) => {
  const RATE = 48_000;
  const run = results => {
    const d = create({ rateHz: RATE, settings: { freqHz: 14_074_000 }, now: () => 0, decode: () => results });
    const start = slotMs * 1000;
    const block = new Float32Array(RATE);
    const blocks = Math.ceil(slotMs / 1000) + 2;
    for (let i = 0; i < blocks; i++) d.process(block, RATE, start + i * 1000);
    void dueMs;
    return d;
  };

  it('puts callers on the map, with the rings and the fit an HF map wants', () => {
    const { map } = run([{ text: 'CQ SP5ABC KO02', type: 'standard', freqHz: 1000, dtSec: 0.5, score: 10 }, { text: 'W9XYZ K1ABC FN42', type: 'standard', freqHz: 1500, dtSec: 0.5, score: 10 }]).snapshot();
    expect(map.points.map(p => p.label).sort()).toEqual(['K1ABC', 'SP5ABC']);
    expect(map).toMatchObject({ tracks: [], ringsKm: [1000, 5000, 10000], fit: 'points' });
  });

  it('a message type it cannot read is no row and no message', () => {
    const d = run([{ text: '<unsupported type 3>', type: 'unsupported', freqHz: 1000, dtSec: 0.5, score: 10 }, { text: 'CQ SP5ABC KO02', type: 'standard', freqHz: 1000, dtSec: 0.5, score: 10 }]);
    expect(d.snapshot().list.rows.map(r => r.text)).toEqual(['CQ SP5ABC KO02']);
    expect(d.stats().messages).toBe(1);
  });

  it('hands its decode one hash book, slot after slot', () => {
    const books = new Set();
    const d = create({ rateHz: RATE, settings: { freqHz: 14_074_000 }, now: () => 0, decode: (_buf, _rate, options) => { books.add(options.hashes); return []; } });
    const block = new Float32Array(RATE);
    const total = Math.ceil((3 * slotMs) / 1000) + 2;
    for (let i = 0; i < total; i++) d.process(block, RATE, slotMs * 1000 + i * 1000);
    expect(books.size).toBe(1);
  });
});
