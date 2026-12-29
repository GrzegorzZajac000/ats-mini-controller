// App code (not a port). Comm-B
// inference (the clean-room specification)
// on its worked examples B60, B60-DP, B40, B50 and B20,
// on the physically consistent registers (helpers/decoderFrames.js
// commB), on 10 000 seeded random AP-valid payloads, and the rule that an
// AP whose address is not known is never shown.
import { describe, expect, it } from 'vitest';
import { createTracker } from '@/sdr/decoders/adsb/aircraft.js';
import { inferCommB, machIsa, soundKn } from '@/sdr/decoders/adsb/commb.js';
import { commB, df11 } from './helpers/decoderFrames.js';
import { hexBytes, rng } from './helpers/adsbTestSignal.js';

const KNOWN = 0x489a3c;
const DF11_KNOWN = '5D489A3CF46B5E'; // the worked DF 11 frame
const counters = () => ({ messages: 0, frames: 0, crcOk: 0, corrected: 0, dropped: 0, apUnknown: 0, commbAmbiguous: 0 });
const noFetch = () => Promise.reject(new Error('offline'));

function tracker() {
  const c = counters();
  const t = createTracker({ counters: c, fetchJson: noFetch });
  return { t, c, feed: (hex, at) => t.accept(hexBytes(hex), hex.length * 4, 0, at) };
}

const row = t => t.build().table.rows[0]?.cells;

describe('the worked examples', () => {
  it('ISA values as the specification computes them', () => {
    expect(machIsa(250, 38_000)).toBeCloseTo(0.78941, 4);
    expect(machIsa(250, 10_000)).toBeCloseTo(0.4523, 3);
    expect(machIsa(300, 30_000)).toBeCloseTo(0.7906, 3);
    expect(soundKn(38_000)).toBeCloseTo(573.569, 2);
  });

  it('B60, B60-DP, B40, B50 and B20 decode as written', () => {
    const { t, c, feed } = tracker();
    expect(feed(DF11_KNOWN, 0)).toBe(true);
    expect(feed('A0001838F8E9F5317F07E1213993', 100)).toBe(true);
    let cells = row(t);
    expect(cells.ias).toBe(250);
    expect(cells.mach).toBeCloseTo(0.788, 3);
    expect(cells.vrFpm).toBe(-1024);
    expect(cells.altFt).toBe(38_000);
    const b60 = inferCommB(hexBytes('A0001838F8E9F5317F07E1213993'), { h: 38_000 });
    expect(b60.bds).toBe(0x60);
    expect(b60.headingDeg).toBeCloseTo(339.96, 2);
    expect(b60.ivvFpm).toBe(-992);
    // DP: the known register by the modified AA.
    expect(feed('A0001838F8E9F5317F07E1413993', 200)).toBe(true);
    expect(c.apUnknown).toBe(0);
    expect(feed('A0001838CA3E51F0A80186E97776', 300)).toBe(true);
    expect(row(t).selAltFt).toBe(38_000);
    const b40 = inferCommB(hexBytes('A0001838CA3E51F0A80186E97776'), { h: 38_000 });
    expect(b40).toMatchObject({ bds: 0x40, mcpFt: 38_000, fmsFt: 38_000 });
    expect(b40.baroMb).toBeCloseTo(1013.2, 5);
    const b50 = inferCommB(hexBytes('A0001838839F5B3BA03CE23ED113'), { h: 38_000, adsb: { gsKn: 475.4, trackDeg: 345.38, vrFpm: 0 } });
    expect(b50).toMatchObject({ bds: 0x50, gsKn: 476, tasKn: 452 });
    expect(b50.rollDeg).toBeCloseTo(4.921875, 6);
    expect(b50.trackDeg).toBeCloseTo(345.41, 2);
    expect(b50.rateDegS).toBeCloseTo(0.21875, 6);
    // B20 in DF 21: call sign and squawk 7700 (an alert row).
    expect(feed('A8000AAA200420F1CB3820EF5F45', 400)).toBe(true);
    cells = row(t);
    expect(cells.call).toBe('ABC123');
    expect(cells.squawk).toBe('7700');
    expect(t.build().list.rows.map(r => r.alert)).toEqual(['sq7700']);
    expect(c.commbAmbiguous).toBe(0);
  });
});

// Physically consistent registers.
const P = Math.PI / 180;
function consistent(bds, r) {
  const h = 5000 + Math.round(r() * 36_000);
  if (bds === 0x40) {
    return { h, fields: { mcpFt: 16 * Math.round((r() * 45_000) / 16), fmsFt: 16 * Math.round((r() * 45_000) / 16), baroMb: Math.round(9500 + r() * 1000) / 10, vnav: r() < 0.5, altHold: r() < 0.5, approach: false, targetSource: Math.floor(r() * 4) } };
  }
  const isaA = 38.967854 * Math.sqrt(h <= 36_089 ? 288.15 - 0.0019812 * h : 216.65);
  if (bds === 0x50) {
    const minTas = h < 10_000 ? 80 : h < 20_000 ? 150 : 250;
    const tas = 2 * Math.round(Math.max(minTas + 10, Math.min(0.9 * isaA, (0.4 + r() * 0.45) * isaA)) / 2);
    const roll = (45 / 256) * Math.round(((r() * 2 - 1) * 25) / (45 / 256));
    const rate = (8 / 256) * Math.round(((1091 * Math.tan(roll * P)) / tas) / (8 / 256));
    const gs = 2 * Math.round((tas + (r() * 2 - 1) * 150) / 2);
    return { h, fields: { rollDeg: roll, trackDeg: (90 / 512) * Math.round((r() * 359) / (90 / 512)), gsKn: Math.max(60, gs), trackRateDegS: rate, tasKn: tas } };
  }
  const ias = 150 + Math.round(r() * 200);
  const p = h <= 36_089 ? 101_325 * (1 - 6.87559e-6 * h) ** 5.25588 : 22_632.06 * Math.exp(-(h - 36_089.24) / 20_805.8);
  const qc = 101_325 * ((1 + 0.2 * (ias / 661.4786) ** 2) ** 3.5 - 1);
  const mach = 0.004 * Math.round(Math.sqrt(5 * ((qc / p + 1) ** (2 / 7) - 1)) / 0.004);
  const baro = 32 * Math.round(((r() * 2 - 1) * 3000) / 32);
  if (mach > 0.95 || mach < 0.1) return consistent(bds, r);
  return { h, fields: { headingDeg: (90 / 512) * Math.round((r() * 359) / (90 / 512)), iasKn: ias, mach, baroRateFpm: baro, ivvFpm: baro + 32 * Math.round(((r() * 2 - 1) * 600) / 32) } };
}

describe('inference rates', () => {
  it('builder-made BDS 4,0 / 5,0 / 6,0 replies are inferred correctly ≥ 99 %', () => {
    const r = rng(2727);
    const N = 3000;
    for (const bds of [0x40, 0x50, 0x60]) {
      let right = 0;
      let ambiguous = 0;
      for (let k = 0; k < N; k++) {
        const { h, fields } = consistent(bds, r);
        const out = inferCommB(hexBytes(commB(bds, fields, { icao: KNOWN, altFt: 25 * Math.round(h / 25) })), { h: 25 * Math.round(h / 25) });
        if (out === 'ambiguous') ambiguous += 1;
        else if (out?.bds === bds) right += 1;
      }
      process.stdout.write(`BDS ${bds.toString(16)}: ${((100 * right) / N).toFixed(2)} % right, ${((100 * ambiguous) / N).toFixed(2)} % ambiguous\n`);
      expect(right / N).toBeGreaterThanOrEqual(0.99);
    }
  });

  it('on 10 000 seeded random AP-valid DF 20/21 payloads, acceptance (any BDS) ≤ 1 %', () => {
    const r = rng(1027);
    let accepted = 0;
    const { t, c, feed } = tracker();
    feed(DF11_KNOWN, 0);
    for (let k = 0; k < 10_000; k++) {
      const hex = Array.from({ length: 14 }, () => Math.floor(r() * 16).toString(16)).join('');
      const df = k % 2 ? 21 : 20;
      const frame = commB(0x60, null, { icao: KNOWN, df, altFt: 5000 + 25 * Math.floor(r() * 1400), mb: hex });
      const out = inferCommB(hexBytes(frame), { h: df === 20 ? 30_000 : null });
      if (out && out !== 'ambiguous' && out.bds !== 0x20) accepted += 1;
      if (out?.bds === 0x20) accepted += 1;
      expect(feed(frame, 1000)).toBe(true);
    }
    process.stdout.write(`random payloads accepted: ${((100 * accepted) / 10_000).toFixed(3)} %\n`);
    expect(accepted / 10_000).toBeLessThanOrEqual(0.01);
    expect(c.apUnknown).toBe(0);
    expect(t.build().table.rows).toHaveLength(1);
  });

  it('an AP whose address is not in the known set is never shown', () => {
    const { t, c, feed } = tracker();
    const other = 0x3c6544;
    expect(feed(commB(0x60, null, { icao: other, mb: 'F8E9F5317F07E1' }), 0)).toBe(false);
    expect(feed(commB(0x20, { call: 'DLH1' }, { icao: other, df: 21 }), 0)).toBe(false);
    expect(t.build().table.rows).toHaveLength(0);
    expect(c.apUnknown).toBe(2);
    // Known through DF 11, then forgotten after 60 s: shown, then never again.
    feed(df11({ icao: other }), 1000);
    expect(feed(commB(0x60, null, { icao: other, mb: 'F8E9F5317F07E1' }), 2000)).toBe(true);
    const msgs = row(t).msgs;
    expect(feed(commB(0x60, null, { icao: other, mb: 'F8E9F5317F07E1' }), 62_000)).toBe(false);
    expect(row(t).msgs).toBe(msgs);
    // A DP reply whose register then fails its own rules is dropped whole.
    feed(df11({ icao: other }), 70_000);
    const before = row(t).msgs;
    expect(feed(commB(0x40, null, { icao: other, dp: true, mb: 'F8E9F5317F07E1' }), 70_100)).toBe(true);
    expect(row(t).msgs).toBe(before);
  });
});
