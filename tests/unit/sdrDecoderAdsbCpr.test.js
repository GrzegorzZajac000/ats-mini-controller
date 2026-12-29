// App code (not a port). CPR
// global, local and surface decoding against the worked examples C1–C5 of
// the clean-room specification (the values
// are quoted from there, where the working is shown), and a round trip
// through the independent encoder (helpers/decoderFrames.js). Bounds per
// Airborne ≤ 5.1 m for |lat| ≤ 85°, 9 m up to 87°.
import { describe, expect, it } from 'vitest';
import { cprGlobal, cprLocal, cprNL } from '@/sdr/decoders/adsb/cpr.js';
import { haversineKm } from '@/sdr/aviation/geo.js';
import { cprEncode, cprNL as u1NL } from './helpers/decoderFrames.js';
import { rng } from './helpers/adsbTestSignal.js';

const m = (a, b) => haversineKm(a, b) * 1000;
const near = (got, lat, lon, eps = 1e-6) => {
  expect(got).not.toBeNull();
  expect(Math.abs(got.lat - lat)).toBeLessThan(eps);
  expect(Math.abs(got.lon - lon)).toBeLessThan(eps);
};

describe('NL', () => {
  it('matches the table at its transitions and the encoder’s formula everywhere', () => {
    expect(cprNL(0)).toBe(59);
    expect(cprNL(52.256882)).toBe(36);
    expect(cprNL(-52.256882)).toBe(36);
    expect(cprNL(53.0951615280 - 1e-7)).toBe(36);
    expect(cprNL(53.0951615280 + 1e-7)).toBe(35);
    expect(cprNL(10.4704713 - 1e-7)).toBe(59);
    expect(cprNL(10.4704713 + 1e-7)).toBe(58);
    expect(cprNL(86.9)).toBe(2);
    expect(cprNL(87)).toBe(1);
    expect(cprNL(90)).toBe(1);
    const r = rng(5);
    for (let k = 0; k < 20_000; k++) {
      const lat = (r() * 2 - 1) * 90;
      expect(cprNL(lat)).toBe(u1NL(lat));
    }
  });
});

const TWO17_MINUS = n => 131_072 - n;

describe('worked examples', () => {
  it('C1 → C2: global decode with the odd message last, and with the even one last', () => {
    near(cprGlobal(11_928, 92_993, 4_314, 73_967, true), 52.256889, 20.909964);
    near(cprGlobal(11_928, 92_993, 4_314, 73_967, false), 52.256882, 20.910034);
    expect(m(cprGlobal(11_928, 92_993, 4_314, 73_967, true), { lat: 52.2569, lon: 20.91 })).toBeCloseTo(2.73, 1);
  });
  it('C3: local decode of the even message against (52.0°, 21.0°)', () => {
    near(cprLocal(11_928, 92_993, false, 52, 21), 52.256882, 20.910034);
  });
  it('C4: surface, both messages, against the receiver (52.23°, 21.01°)', () => {
    near(cprLocal(50_699, 101_799, false, 52.23, 21.01, true), 52.164997, 20.967007);
    near(cprLocal(20_163, 25_828, true, 52.23, 21.01, true), 52.164995, 20.966995);
  });
  it('a local decode past a pole (|lat| > 90°) is rejected, like a failed jump check', () => {
    expect(cprLocal(0, 1000, false, 89.9, 0)).toBeNull();
    expect(cprLocal(0, TWO17_MINUS(1000), false, -89.9, 0)).toBeNull();
    // Positive control: the same reference with a latitude inside the range decodes.
    expect(cprLocal(0, 120_000, false, 89.9, 0)).not.toBeNull();
  });
  it('C5: a pair straddling the NL 36/35 transition is rejected', () => {
    expect(cprGlobal(0, 111_262, 116_508, 92_017, true)).toBeNull();
    expect(cprGlobal(0, 111_262, 116_508, 92_017, false)).toBeNull();
  });
  it('the independent encoder reproduces C1 and C4', () => {
    expect(cprEncode(52.2569, 20.91, 0)).toEqual({ yz: 92_993, xz: 11_928 });
    expect(cprEncode(52.2569, 20.91, 1)).toEqual({ yz: 73_967, xz: 4_314 });
    expect(cprEncode(52.165, 20.967, 0, 19)).toEqual({ yz: 101_799, xz: 50_699 });
  });
});

describe('round trip through the independent encoder, 1 000 seeded positions', () => {
  it('global airborne, both orders: ≤ 5.1 m for |lat| ≤ 85°, ≤ 9 m up to 87°', () => {
    const r = rng(26);
    let worst = 0;
    let worstHigh = 0;
    for (let k = 0; k < 1000; k++) {
      const high = k % 10 === 9;
      const lat = high ? (r() < 0.5 ? -1 : 1) * (85 + r() * 2) : (r() * 2 - 1) * 85;
      const lon = (r() * 2 - 1) * 180;
      const e = cprEncode(lat, lon, 0);
      const o = cprEncode(lat, lon, 1);
      for (const oddLast of [false, true]) {
        const got = cprGlobal(e.xz, e.yz, o.xz, o.yz, oddLast);
        if (got === null) {
          // Only a pair whose two latitudes sit on either side of a transition may be refused.
          expect(cprNL(lat + 0.001)).not.toBe(cprNL(lat - 0.001));
          continue;
        }
        const err = m(got, { lat, lon });
        if (high) worstHigh = Math.max(worstHigh, err);
        else worst = Math.max(worst, err);
      }
    }
    expect(worst).toBeLessThanOrEqual(5.1);
    expect(worstHigh).toBeLessThanOrEqual(9);
  });

  it('local airborne against a reference within 150 NM, and surface within 40 NM', () => {
    const r = rng(27);
    let air = 0;
    let surf = 0;
    for (let k = 0; k < 1000; k++) {
      const lat = (r() * 2 - 1) * 80;
      const lon = (r() * 2 - 1) * 180;
      const odd = k % 2;
      const dN = ((r() * 2 - 1) * 150) / 60;
      const ref = { lat: Math.max(-89, Math.min(89, lat + dN * 0.7)), lon: lon + (dN * 0.7) / Math.cos((lat * Math.PI) / 180) };
      const a = cprEncode(lat, lon, odd);
      if (m(ref, { lat, lon }) < 150 * 1852) air = Math.max(air, m(cprLocal(a.xz, a.yz, odd, ref.lat, ref.lon), { lat, lon }));
      if (Math.abs(lat) > 70) continue;
      const s = cprEncode(lat, lon, odd, 19);
      const d = ((r() * 2 - 1) * 40) / 60;
      const sref = { lat: lat + d * 0.7, lon: lon + (d * 0.7) / Math.cos((lat * Math.PI) / 180) };
      const got = cprLocal(s.xz, s.yz, odd, sref.lat, sref.lon, true);
      surf = Math.max(surf, m({ lat: got.lat, lon: got.lon - (got.lon - lon > 180 ? 360 : got.lon - lon < -180 ? -360 : 0) }, { lat, lon }));
    }
    expect(air).toBeLessThanOrEqual(5.1);
    expect(surf).toBeLessThanOrEqual(1.5);
  });

  it('local decode across the antimeridian stays in [−180°, 180°)', () => {
    for (const [lat, lon, refLon] of [[10, 179.99, -179.99], [-35, 179.95, -179.9], [60, -179.99, 179.98]]) {
      for (const odd of [0, 1]) {
        const { yz, xz } = cprEncode(lat, lon, odd);
        const got = cprLocal(xz, yz, odd === 1, lat, refLon, false);
        expect(got.lon).toBeGreaterThanOrEqual(-180);
        expect(got.lon).toBeLessThan(180);
        expect(m(got, { lat, lon })).toBeLessThan(10);
      }
    }
  });

  it('every pair straddling an NL transition is rejected, never placed', () => {
    const t = 1 - Math.cos(Math.PI / 30);
    for (let nl = 2; nl <= 59; nl++) {
      const latNL = (180 / Math.PI) * Math.acos(Math.sqrt(t / (1 - Math.cos((2 * Math.PI) / nl))));
      for (const sign of [1, -1]) {
        for (const lon of [-170.5, 0.3, 20, 133.7]) {
          const below = sign * (latNL - 0.002);
          const above = sign * (latNL + 0.002);
          const e = cprEncode(below, lon, 0);
          const o = cprEncode(above, lon, 1);
          expect(cprGlobal(e.xz, e.yz, o.xz, o.yz, true)).toBeNull();
          const e2 = cprEncode(above, lon, 0);
          const o2 = cprEncode(below, lon, 1);
          expect(cprGlobal(e2.xz, e2.yz, o2.xz, o2.yz, false)).toBeNull();
        }
      }
    }
  });
});
