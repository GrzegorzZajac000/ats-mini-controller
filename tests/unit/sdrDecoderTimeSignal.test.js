// App code (not a port).
// The `timeSignal` decoder. Signals come from helpers/timeSignalGen.js; the
// vectors at the end are typed by hand from the broadcasters' documents, so a
// misreading shared by generator and decoder cannot pass them.
import { describe, expect, it } from 'vitest';
import { createDecoder } from '@/sdr/decoders/timeSignal/load.js';
import { TIME_FORMATS, stationsAt } from '@/sdr/decoders/timeSignal/formats.js';
import { RATE, SHAPES, buildIq, dcfMinute, eczasFrame, eczasIq, jjyMinute, msfMinute, wwvMinute, wwvbMinute } from './helpers/timeSignalGen.js';

const START = Date.UTC(2026, 10, 8, 12, 0);
const MINUTE = 60_000;

function run({ I, Q }, settings) {
  const d = createDecoder({ rateHz: RATE, settings, now: () => 0 });
  const block = 200;
  let at = START;
  for (let i = 0; i < I.length; i += block) {
    d.process({ I: I.subarray(i, i + block), Q: Q.subarray(i, i + block) }, RATE, at);
    at += (block * 1000) / RATE;
  }
  return d.snapshot().list.rows;
}

const minutesOf = (fn, n, add = 0) => Array.from({ length: n }, (_, i) => fn(START + i * MINUTE + add));

describe('the second-marked codes', () => {
  it('DCF77: the minute after each frame, converted from CET', () => {
    const minutes = minutesOf(ms => [...dcfMinute(ms), 'none'], 5, MINUTE);
    const rows = run(buildIq({ minutes, shape: SHAPES.dcf77 }), { station: 'dcf77', freqHz: 77_500 });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].station).toBe('DCF77');
    expect((rows[1].utcMs - rows[0].utcMs)).toBe(MINUTE);
    expect(rows.at(-1).utcMs % MINUTE).toBe(0);
    expect(rows[0].utcMs).toBeGreaterThan(START);
    expect(rows[0].utcMs).toBeLessThan(START + 6 * MINUTE);
  });

  it('MSF: A and B bits, odd parity', () => {
    const minutes = minutesOf(ms => {
      const { a, b } = msfMinute(ms);
      return ['M', ...a.slice(1).map((v, i) => ({ a: v, b: b[i + 1] }))];
    }, 5, MINUTE);
    const rows = run(buildIq({ minutes, shape: SHAPES.msf }), { station: 'msf', freqHz: 60_000 });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].station).toBe('MSF');
    expect(rows[1].utcMs - rows[0].utcMs).toBe(MINUTE);
  });

  it('WWVB: the double marker opens the frame', () => {
    const rows = run(buildIq({ minutes: minutesOf(wwvbMinute, 5), shape: SHAPES.wwvb }), { station: 'wwvb', freqHz: 60_000 });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].station).toBe('WWVB');
    expect(rows[1].utcMs - rows[0].utcMs).toBe(MINUTE);
  });

  it('JJY: the rising edge marks the second, time is JST', () => {
    const rows = run(buildIq({ minutes: minutesOf(jjyMinute, 5), shape: SHAPES.jjy }), { station: 'jjy', freqHz: 40_000 });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].station).toBe('JJY');
    expect(rows[0].utcMs % MINUTE).toBe(0);
    expect(rows[0].utcMs).toBeGreaterThanOrEqual(START);
  });

  it('WWV: the 100 Hz subcarrier on the envelope', () => {
    const rows = run(buildIq({ minutes: minutesOf(wwvMinute, 5), wwv: true, noise: 0.05 }), { station: 'wwv', freqHz: 10_000_000 });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].station).toBe('WWV/WWVH');
    expect(rows[1].utcMs - rows[0].utcMs).toBe(MINUTE);
  });

  it('auto reads the three 60 kHz formats and names the one that decodes', () => {
    const rows = run(buildIq({ minutes: minutesOf(wwvbMinute, 5), shape: SHAPES.wwvb }), { freqHz: 60_000 });
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(new Set(rows.map(r => r.station))).toEqual(new Set(['WWVB']));
  });

  it('noise alone gives no row', () => {
    const n = 180 * RATE;
    const I = new Float32Array(n);
    const Q = new Float32Array(n);
    let a = 12345;
    for (let i = 0; i < n; i++) { a = (a * 1103515245 + 12345) & 0x7fffffff; I[i] = (a / 0x7fffffff) - 0.5; a = (a * 1103515245 + 12345) & 0x7fffffff; Q[i] = (a / 0x7fffffff) - 0.5; }
    expect(run({ I, Q }, { freqHz: 60_000 })).toEqual([]);
  });

  it('auto knows only the stations\' own frequencies', () => {
    expect(stationsAt(77_500)).toEqual(['dcf77']);
    expect(stationsAt(10_000_400)).toEqual(['wwv']);
    expect(stationsAt(145_000_000)).toEqual([]);
  });
});

describe('e-CzasPL', () => {
  it('reads a clock frame when the next one agrees, through AM and a carrier offset', () => {
    const t0 = Date.UTC(2026, 10, 8, 12, 0);
    const frames = [0, 60, 120].map(s => ({ at: s + 1, bits: eczasFrame({ utcMs: t0 + s * 1000 }) }));
    const rows = run(eczasIq({ seconds: 130, frames }), { station: 'eczas', freqHz: 225_000 });
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0].station).toBe('e-CzasPL');
    expect(rows[0].utcMs).toBe(t0 + 60_000);
    expect(rows[0].zoneH).toBe(1);
  });

  it('a lone frame is not shown', () => {
    const frames = [{ at: 1, bits: eczasFrame({ utcMs: Date.UTC(2026, 0, 1) }) }];
    expect(run(eczasIq({ seconds: 8, frames }), { station: 'eczas', freqHz: 225_000 })).toEqual([]);
  });
});

describe('hand-typed vectors', () => {
  const edges = Array.from({ length: 70 }, (_, i) => i * 1000);

  // NIST SP 432 (2002), the WWVB example: 2001, day 258, 18:42 UTC. Typed second by second from table figure 2.6.
  it('WWVB, SP 432 example', () => {
    const v = new Array(60).fill(0);
    [0, 9, 19, 29, 39, 49, 59].forEach(s => { v[s] = 'P'; });
    [1, 7].forEach(s => { v[s] = 1; }); // 40 + 2 minutes
    [13, 15].forEach(s => { v[s] = 1; }); // 10 + 8 hours
    [22, 26, 28, 30].forEach(s => { v[s] = 1; }); // 200 + 40 + 10 + 8 days
    v[53] = 1; // year 1
    const vals = ['P', ...v];
    expect(TIME_FORMATS.wwvb.frame(vals, edges).utcMs).toBe(Date.UTC(2001, 0, 1, 18, 42) + 257 * 86_400_000);
  });

  // NIST SP 432 (2002), the WWV example: 2001, day 173, 21:10 UTC, from table 3.13.
  it('WWV, SP 432 example', () => {
    const v = new Array(60).fill(0);
    v[0] = 'none';
    [9, 19, 29, 39, 49, 59].forEach(s => { v[s] = 'P'; });
    v[4] = 1; // year 1
    v[15] = 1; // 10 minutes
    v[20] = 1; v[26] = 1; // 1 + 20 hours
    [30, 31].forEach(s => { v[s] = 1; }); // day 3
    [35, 36, 37].forEach(s => { v[s] = 1; }); // 70 days
    v[40] = 1; // 100 days
    const vals = ['P', ...v];
    expect(TIME_FORMATS.wwv.frame(vals, edges).utcMs).toBe(Date.UTC(2001, 0, 1, 21, 10) + 172 * 86_400_000);
  });

  // DCF77, typed: Sun 2026-11-08 13:05 CET (12:05 UTC).
  it('DCF77 with even parity by hand', () => {
    const v = new Array(59).fill(0);
    v[18] = 1; v[20] = 1;
    v[21] = 1; v[23] = 1; v[28] = 0; // minute 05, parity even (two ones)
    v[29] = 1; v[30] = 1; v[33] = 1; v[35] = 1; // hour 13, parity even (four)
    v[39] = 1; // day 08
    [42, 43, 44].forEach(s => { v[s] = 1; }); // Sunday = 7
    v[45] = 1; v[49] = 1; // month 11 = 1 + 10
    v[51] = 1; v[52] = 1; v[55] = 1; // year 26 = 2 + 4 + 20
    let sum = 0;
    for (let i = 36; i <= 57; i++) sum += v[i];
    v[58] = sum % 2;
    const vals = [...v, 'none'];
    expect(TIME_FORMATS.dcf77.frame(vals, edges).utcMs).toBe(Date.UTC(2026, 10, 8, 12, 5));
  });
});
