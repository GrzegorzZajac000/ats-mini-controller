// App code (not a port).
// Follows: Bell 202 AFSK, TAPR AX.25 v2.2, APRS101 (+ 1.1/1.2 addenda).
// The `aprs` decoder through the decoder contract: its registry entry,
// the views (packets, stations with km from the receiver, map with tracks),
// FCS-bad frames counted and never shown, the exports, seeded fuzz.
import { describe, expect, it } from 'vitest';
import { decoderById } from '@/sdr/decoders/registry.js';
import { exportOutput } from '@/sdr/decoders/exports.js';
import { describeDecoderContract } from './decoder.contract.js';
import { ax25UiBytes, fmTap, inBlocks, toHex } from '../unit/helpers/aprsTestSignal.js';

const RATE = 48_000;
const T0 = 1_700_000_000_000;
const entry = decoderById('aprs');

const FRAMES = [
  ax25UiBytes({ src: 'SP5ABC-9', dst: 'APRS', path: ['WIDE1-1'], info: '!5213.50N/02100.00E>088/036Mobile' }),
  ax25UiBytes({ src: 'SP5XYZ', dst: 'S32UVT', path: ['SR5WA*', 'WIDE2-1'], info: '`(#fn"O>/Mic-E' }),
  ax25UiBytes({ src: 'SP5ABC-9', dst: 'APRS', path: ['WIDE1-1'], info: '!5214.50N/02101.00E>090/030Mobile' }),
  ax25UiBytes({ src: 'SP5MSG', dst: 'APRS', info: ':SP5ABC-9 :Hello{12' }),
];

const signal = (opts = {}) => fmTap({ frames: FRAMES.map(toHex), seconds: FRAMES.length + 0.2, ...opts });

describeDecoderContract('aprs', {
  entry,
  rateHz: RATE,
  decodes: true,
  settings: { freqHz: 144_800_000, receiverGrid: 'KO02md' },
  blocks: () => inBlocks(signal({ cnDb: 20, seed: 9 })),
});

function decode(sig = signal(), settings = { freqHz: 144_800_000, receiverGrid: 'KO02md' }) {
  return entry.load().then(({ createDecoder }) => {
    const d = createDecoder({ rateHz: RATE, settings, now: () => T0 });
    let at = T0;
    for (const b of inBlocks(sig)) {
      d.process(b, RATE, at);
      at += (b.length / RATE) * 1000;
    }
    return d;
  });
}

describe('the aprs entry', () => {
  it('is its registry row', () => {
    expect(entry).toMatchObject({ id: 'aprs', family: 'amateur', legalClass: 'L0', runsIn: 'main' });
    expect(entry.needs.tap).toBe('fm');
    expect([...entry.views]).toEqual(['list', 'table', 'map']);
    expect([...entry.exports]).toEqual(['csv', 'kml', 'gpx', 'json']);
  });
});

describe('aprs views', () => {
  it('lists every packet in the monitor form, with its stream time and frequency', async () => {
    const d = await decode();
    const { list } = d.snapshot();
    expect(list.rows.map(r => r.text)).toEqual([
      'SP5ABC-9>APRS,WIDE1-1:!5213.50N/02100.00E>088/036Mobile',
      'SP5XYZ>S32UVT,SR5WA*,WIDE2-1:`(#fn"O>/Mic-E',
      'SP5ABC-9>APRS,WIDE1-1:!5214.50N/02101.00E>090/030Mobile',
      'SP5MSG>APRS::SP5ABC-9 :Hello{12',
    ]);
    expect(list.rows.map(r => r.kind)).toEqual(['position', 'mice', 'position', 'message']);
    expect(list.rows.every(r => r.freqHz === 144_800_000)).toBe(true);
    // Stream time: the second frame starts about 1 s after the first.
    const [a, b] = list.rows;
    expect(b.atMs - a.atMs).toBeGreaterThan(800);
    expect(b.atMs - a.atMs).toBeLessThan(1200);
    expect(d.stats()).toMatchObject({ messages: 4, fcsBad: 0, rejected: 0 });
  });

  it('keeps one table row a station, newest first, km from the receiver locator', async () => {
    const d = await decode();
    const { table } = d.snapshot();
    expect(table.columns.map(c => c.key)).toEqual(['call', 'last', 'km', 'path', 'comment']);
    expect(table.columns.every(c => c.labelKey.startsWith('SdrDecoderAprs.columns.'))).toBe(true);
    expect(table.rows.map(r => r.key)).toEqual(['SP5MSG', 'SP5ABC-9', 'SP5XYZ']);
    const abc = table.rows[1].cells;
    expect(abc).toMatchObject({ call: 'SP5ABC-9', path: 'WIDE1-1', comment: 'Mobile' });
    // KO02md's centre is 52.1458 N, 21.0417 E; 52°14.50'N 21°01.00'E is about 10.8 km north of it.
    expect(abc.km).toBeGreaterThan(10);
    expect(abc.km).toBeLessThan(11.5);
    expect(table.rows[0].cells.km).toBeNull(); // no position
    // The Mic-E station is in Arizona: thousands of km.
    expect(table.rows[2].cells.km).toBeGreaterThan(9000);
  });

  it('maps positioned stations with headings and a track of their positions', async () => {
    const d = await decode();
    const { map } = d.snapshot();
    expect(map.points.map(p => p.key)).toEqual(['SP5ABC-9', 'SP5XYZ']);
    expect(map.points[0]).toMatchObject({ label: 'SP5ABC-9', headingDeg: 90 });
    const track = map.tracks.find(t => t.key === 'SP5ABC-9');
    expect(track.coords).toHaveLength(2);
    expect(track.coords[0][0]).toBeCloseTo(52 + 13.5 / 60, 5);
  });

  it('without a locator the km column is empty; a new locator recomputes it', async () => {
    const d = await decode(signal(), { freqHz: 144_800_000 });
    expect(d.snapshot().table.rows.every(r => r.cells.km === null)).toBe(true);
    d.setSettings({ receiverGrid: 'KO02md' });
    expect(d.snapshot().table.rows[1].cells.km).toBeGreaterThan(0);
  });

  it('counts FCS-bad frames and never shows them', async () => {
    const bad = FRAMES.map(b => { const c = [...b]; c[c.length - 1] ^= 0x55; return c; });
    const d = await decode(fmTap({ frames: bad.map(toHex), seconds: 4.2 }));
    expect(d.snapshot().list.rows).toEqual([]);
    expect(d.stats()).toMatchObject({ messages: 0, fcsBad: 4 });
  });

  it('exports CSV (stations), KML and GPX (tracks) and JSON', async () => {
    const d = await decode();
    const output = { id: 'aprs', legalClass: 'L0', view: d.snapshot() };
    for (const format of ['csv', 'kml', 'gpx', 'json']) {
      const res = exportOutput(output, format, { nowMs: T0 });
      expect(res.ok).toBe(true);
    }
    const csv = await exportOutput(output, 'csv', { nowMs: T0 }).blob.text();
    expect(csv.split('\r\n')[0]).toBe('call,last,km,path,comment');
    const gpx = await exportOutput(output, 'gpx', { nowMs: T0 }).blob.text();
    expect(gpx).toContain('<name>SP5ABC-9</name>');
  });

  it('caps the list at 500 rows, counting the rest', async () => {
    const { createDecoder } = await entry.load();
    const one = fmTap({ frames: [toHex(FRAMES[1])], seconds: 0.6, periodMs: 600 });
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => T0 });
    for (let i = 0; i < 505; i++) d.process(one, RATE, T0 + i * 600);
    const { list } = d.snapshot();
    expect(list.rows).toHaveLength(500);
    expect(list.dropped).toBe(5);
    expect(d.stats().messages).toBe(505);
  }, 60_000);

  it('seeded bit flips and truncations never throw and never show a bad frame', async () => {
    const { createDecoder } = await entry.load();
    let x = 7;
    const rnd = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x >>> 8; };
    const mangled = FRAMES.flatMap(b => [0, 1, 2].map(() => {
      const c = [...b];
      for (let k = 0; k < 1 + (rnd() % 3); k++) c[rnd() % c.length] ^= 1 << (rnd() % 8);
      return c.slice(0, Math.max(3, c.length - (rnd() % 6)));
    }));
    const d = createDecoder({ rateHz: RATE, settings: {}, now: () => T0 });
    const sig = fmTap({ frames: mangled.map(toHex), seconds: mangled.length + 0.2 });
    expect(() => { for (const b of inBlocks(sig)) d.process(b, RATE, T0); }).not.toThrow();
    expect(d.snapshot().list.rows).toEqual([]);
    expect(d.stats().fcsBad).toBeGreaterThan(0);
  }, 60_000);

  it('ignores a block that is not the fm tap', async () => {
    const { createDecoder } = await entry.load();
    const d = createDecoder({ rateHz: RATE });
    expect(() => d.process({ I: new Float32Array(8), Q: new Float32Array(8) }, RATE, T0)).not.toThrow();
  });
});
