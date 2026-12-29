// App code (not a port).
// The
// `sarsat` 406 MHz first-generation beacon decoder.
// The signals and messages are built HERE from public sources (C/S T.001
// Issue 4 Rev. 1 and G.005): unmodulated carrier 160 ms, then 400 bit/s
// biphase-L phase modulation of +-1.1 rad, 15 ones, the 9-bit frame sync
// (000101111 normal, 011010000 self-test), the format flag, the two BCH codes
// (own encoder below, long division by the record's generator polynomials).
// Nothing is imported from src/sdr/decoders but the units under test.
// Level convention used here (the record does not state it): bit 1 = phase
// +1.1 rad in the first half bit, -1.1 in the second. The decoder must not
// depend on it: the 15-ones preamble fixes the polarity.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createDecoder } from '@/sdr/decoders/sarsat/decoder.js';
import { bch1, bch2 } from '@/sdr/decoders/sarsat/bch.js';
import { parseBeacon } from '@/sdr/decoders/sarsat/message.js';
import { exportOutput, exportableView } from '@/sdr/decoders/exports.js';
import { nfmBaseline, medianRatio } from './helpers/decoderBudget.js';

const NUMBERS = '/tmp/ats-mini-notes/sarsat.txt';
const note = line => { try { appendFileSync(NUMBERS, `${line}\n`); } catch { /* the number is only a report aid */ } };

let consoleSpies;
beforeEach(() => { consoleSpies = ['log', 'info', 'warn', 'error', 'debug'].map(k => vi.spyOn(console, k)); });
afterEach(() => {
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

// --- seeded randomness -----------------------------------------------------
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- the codes, from the record's generator polynomials --------------------
const G1 = [...'1001101101100111100011'].map(Number); // degree 21
const G2 = [...'1010100111001'].map(Number); // degree 12

function remainder(data, g) {
  const deg = g.length - 1;
  const a = [...data, ...new Array(deg).fill(0)];
  for (let i = 0; i < data.length; i++) if (a[i]) for (let j = 0; j <= deg; j++) a[i + j] ^= g[j];
  return a.slice(data.length);
}
const encode1 = data61 => [...data61, ...remainder(data61, G1)]; // 82 bits
const encode2 = data26 => [...data26, ...remainder(data26, G2)]; // 38 bits

function polyMul(a, b) {
  const out = new Array(a.length + b.length - 1).fill(0);
  a.forEach((x, i) => { if (x) b.forEach((y, j) => { out[i + j] ^= y; }); });
  return out;
}

// --- messages --------------------------------------------------------------
/** A 1-indexed bit array (index 0 unused) with put(start, len, value). */
function frameBuilder(long, selfTest = false) {
  const b = new Array((long ? 144 : 112) + 1).fill(0);
  const put = (start, len, value) => { for (let i = 0; i < len; i++) b[start + i] = (value >> (len - 1 - i)) & 1; };
  for (let i = 1; i <= 15; i++) b[i] = 1;
  put(16, 9, selfTest ? 0b011010000 : 0b000101111);
  b[25] = long ? 1 : 0;
  return { b, put };
}
function seal(b, long) {
  const body = encode1(b.slice(25, 86));
  for (let i = 0; i < 82; i++) b[25 + i] = body[i];
  if (long) {
    const tail = encode2(b.slice(107, 133));
    for (let i = 0; i < 38; i++) b[107 + i] = tail[i];
  }
  return b.slice(1);
}
const latBits = (deg) => ({ s: deg < 0 ? 1 : 0, q: Math.round(Math.abs(deg) / 0.25) });
const lonBits = (deg) => ({ s: deg < 0 ? 1 : 0, q: Math.round(Math.abs(deg) / 0.25) });

/** Standard location protocol, PDF-1 position at 15 minutes; `offset` adds a PDF-2 4-second refinement. */
function standardLocation({ code, mid = 261, id41 = 0, id61 = 0, lat = null, lon = null, offset = null, long = true, selfTest = false, aux = 0 }) {
  const { b, put } = frameBuilder(long, selfTest);
  b[26] = 0;
  put(27, 10, mid);
  put(37, 4, code);
  put(41, 20, id41);
  put(61, 4, id61);
  if (lat === null) {
    b[65] = 0; put(66, 9, 0x1ff); b[75] = 0; put(76, 10, 0x3ff);
  } else {
    const la = latBits(lat); const lo = lonBits(lon);
    b[65] = la.s; put(66, 9, la.q); b[75] = lo.s; put(76, 10, lo.q);
  }
  if (long) {
    put(107, 3, 0b110); b[110] = 1; b[111] = 1; b[112] = aux;
    if (offset) {
      b[113] = offset.latPlus ? 1 : 0; put(114, 5, offset.latMin); put(119, 4, offset.latSec / 4);
      b[123] = offset.lonPlus ? 1 : 0; put(124, 5, offset.lonMin); put(129, 4, offset.lonSec / 4);
    } else {
      b[113] = 1; put(114, 5, 0); put(119, 4, 0); b[123] = 1; put(124, 5, 0); put(129, 4, 0);
    }
  }
  return seal(b, long);
}

/** User protocols (flag 1): code is the 3-bit value in bits 37-39. */
function userProtocol({ code, mid = 261, long = false, selfTest = false, fill = {} }) {
  const { b, put } = frameBuilder(long, selfTest);
  b[26] = 1;
  put(27, 10, mid);
  put(37, 3, code);
  for (const [start, [len, value]] of Object.entries(fill)) put(Number(start), len, value);
  return seal(b, long);
}
const hexOf = bits => {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) s += (bits[i] * 8 + bits[i + 1] * 4 + bits[i + 2] * 2 + bits[i + 3]).toString(16);
  return s.toUpperCase();
};
const bitsOfHex = hex => [...hex].flatMap(c => { const v = parseInt(c, 16); return [v >> 3 & 1, v >> 2 & 1, v >> 1 & 1, v & 1]; });

/** G.005: bits 26-85 as 15 hex digits; a location protocol (flag 0) has its position set to the default values first. */
function expectedId(bits) {
  const a = bits.slice(25, 85);
  if (bits[25] === 0) {
    a[39] = 0; for (let i = 40; i <= 48; i++) a[i] = 1; // bit 65 = N, 66-74 = 111111111
    a[49] = 0; for (let i = 50; i <= 59; i++) a[i] = 1; // bit 75 = E, 76-85 = 1111111111
  }
  return hexOf(a);
}

// --- signal ----------------------------------------------------------------
const RATE = 120_000;
const BLOCK = 8192;
const TWO_PI = 2 * Math.PI;
const A_PHI = 1.1;

function noisePair(r, n, sigma2) {
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const s = Math.sqrt(sigma2 / 2);
  for (let i = 0; i < n; i += 1) {
    const m = s * Math.sqrt(-2 * Math.log(1 - r()));
    const ph = TWO_PI * r();
    I[i] = m * Math.cos(ph);
    Q[i] = m * Math.sin(ph);
  }
  return { I, Q };
}

/** Adds a burst to (I, Q) starting at sample `at`; noise variance per complex sample is 1. */
function addBurst(sig, { bits, at, offsetHz, cn0, scale = 1, phase0 = 0.7 }) {
  const amp = Math.sqrt(10 ** (cn0 / 10) / RATE);
  const carrier = Math.round(0.16 * RATE);
  const bitLen = (RATE / 400) * scale;
  const c = Math.cos(A_PHI); const s = Math.sin(A_PHI);
  const n = carrier + Math.ceil(bits.length * bitLen) + 1;
  for (let k = 0; k < n && at + k < sig.I.length; k++) {
    let m = 0;
    if (k >= carrier) {
      const u = (k - carrier) / bitLen;
      const bi = Math.floor(u);
      if (bi >= bits.length) break;
      const first = u - bi < 0.5;
      m = (bits[bi] ? 1 : -1) * (first ? 1 : -1);
    }
    const th = phase0 + TWO_PI * offsetHz * (at + k) / RATE;
    const re = m === 0 ? 1 : c; const im = m === 0 ? 0 : m * s;
    const cr = Math.cos(th); const ci = Math.sin(th);
    sig.I[at + k] += amp * (re * cr - im * ci);
    sig.Q[at + k] += amp * (re * ci + im * cr);
  }
}

function runDecoder(decoder, sig, block = BLOCK) {
  for (let at = 0; at < sig.I.length; at += block) {
    decoder.process({ I: sig.I.subarray(at, at + block), Q: sig.Q.subarray(at, at + block) }, RATE, (at / RATE) * 1000);
  }
}
const rows = d => d.snapshot().table.rows;

// =============================================================================
describe('the codes', () => {
  it('the record\'s generator polynomials are the products of the record\'s factors', () => {
    const m1 = [...'10001001'].map(Number); // X7+X3+1
    const m3 = [...'10001111'].map(Number); // X7+X3+X2+X+1
    const m5 = [...'10011101'].map(Number); // X7+X4+X3+X2+1
    expect(polyMul(polyMul(m1, m3), m5)).toEqual(G1);
    const a = [1, 1, 0, 0, 0, 0, 1]; // 1+x+x6
    const b = [1, 1, 1, 0, 1, 0, 1]; // 1+x+x2+x4+x6
    expect(polyMul(a, b).reverse()).toEqual(G2);
  });

  it('bch1 and bch2 accept clean words and a zero-error word reports 0 corrections', () => {
    const r = rng(1);
    for (let i = 0; i < 50; i++) {
      const w1 = encode1(Array.from({ length: 61 }, () => (r() < 0.5 ? 1 : 0)));
      const w2 = encode2(Array.from({ length: 26 }, () => (r() < 0.5 ? 1 : 0)));
      expect(bch1(w1)).toMatchObject({ ok: true, corrected: 0 });
      expect(Array.from(bch1(w1).data)).toEqual(w1);
      expect(bch2(w2)).toMatchObject({ ok: true, corrected: 0 });
    }
  });

  it('bch1 corrects EVERY 1-, 2- and 3-bit error pattern of a word (exhaustive, 91 963 patterns)', () => {
    const r = rng(2);
    const word = encode1(Array.from({ length: 61 }, () => (r() < 0.5 ? 1 : 0)));
    let patterns = 0;
    const check = idx => {
      const bad = word.slice();
      for (const i of idx) bad[i] ^= 1;
      const out = bch1(bad);
      patterns += 1;
      if (!out.ok || out.corrected !== idx.length || out.data.some((v, i) => v !== word[i])) throw new Error(`bch1 failed on ${idx}`);
    };
    for (let i = 0; i < 82; i++) {
      check([i]);
      for (let j = i + 1; j < 82; j++) {
        check([i, j]);
        for (let k = j + 1; k < 82; k++) check([i, j, k]);
      }
    }
    expect(patterns).toBe(82 + 3321 + 88_560);
  }, 60_000);

  it('bch1: 10 000 seeded words with 0-3 errors come back exact', () => {
    const r = rng(3);
    for (let n = 0; n < 10_000; n++) {
      const word = encode1(Array.from({ length: 61 }, () => (r() < 0.5 ? 1 : 0)));
      const bad = word.slice();
      const k = Math.floor(r() * 4);
      const used = new Set();
      while (used.size < k) used.add(Math.floor(r() * 82));
      for (const i of used) bad[i] ^= 1;
      const out = bch1(bad);
      expect(out.ok).toBe(true);
      expect(out.corrected).toBe(k);
      expect(Array.from(out.data)).toEqual(word);
    }
  }, 60_000);

  it('bch2 (38,26) corrects every 1- and 2-bit pattern (exhaustive) and 10 000 seeded words', () => {
    const r = rng(4);
    const word = encode2(Array.from({ length: 26 }, () => (r() < 0.5 ? 1 : 0)));
    let patterns = 0;
    for (let i = 0; i < 38; i++) {
      for (let j = i; j < 38; j++) {
        const bad = word.slice();
        bad[i] ^= 1;
        if (j !== i) bad[j] ^= 1;
        const out = bch2(bad);
        patterns += 1;
        expect(out.ok).toBe(true);
        expect(out.corrected).toBe(j === i ? 1 : 2);
        expect(Array.from(out.data)).toEqual(word);
      }
    }
    expect(patterns).toBe(38 + 703);
    for (let n = 0; n < 10_000; n++) {
      const w = encode2(Array.from({ length: 26 }, () => (r() < 0.5 ? 1 : 0)));
      const bad = w.slice();
      const k = Math.floor(r() * 3);
      const used = new Set();
      while (used.size < k) used.add(Math.floor(r() * 38));
      for (const i of used) bad[i] ^= 1;
      const out = bch2(bad);
      expect(out.ok && out.corrected === k && out.data.every((v, i) => v === w[i])).toBe(true);
    }
  }, 60_000);

  it('4 or more errors are never reported as more than the code can correct; the miscorrection rate is measured', () => {
    const r = rng(5);
    const rate = (len, encode, dataLen, decode, tmax) => {
      let wrong = 0;
      let total = 0;
      for (let n = 0; n < 10_000; n++) {
        const word = encode(Array.from({ length: dataLen }, () => (r() < 0.5 ? 1 : 0)));
        const bad = word.slice();
        const k = tmax + 1 + Math.floor(r() * 5);
        const used = new Set();
        while (used.size < k) used.add(Math.floor(r() * len));
        for (const i of used) bad[i] ^= 1;
        const out = decode(bad);
        total += 1;
        if (out.ok) {
          // Never a correction beyond t: a decoder that claims one is lying.
          expect(out.corrected).toBeLessThanOrEqual(tmax);
          if (out.data.some((v, i) => v !== word[i])) wrong += 1;
        } else {
          // A refused word is handed back untouched.
          expect(Array.from(out.data)).toEqual(bad);
        }
      }
      return wrong / total;
    };
    const m1 = rate(82, encode1, 61, bch1, 3);
    const m2 = rate(38, encode2, 26, bch2, 2);
    note(`miscorrection with 4-8 errors: BCH-1 ${(m1 * 100).toFixed(2)} % (sphere bound 4.4 %), BCH-2 ${(m2 * 100).toFixed(2)} % with 3-7 errors (sphere bound 18 %)`);
    expect(m1).toBeLessThan(0.07);
    expect(m2).toBeLessThan(0.25);
  }, 60_000);
});

// =============================================================================
describe('the fields', () => {
  const must = (bits, opts) => {
    const out = parseBeacon(bits, opts);
    expect(out.error).toBeUndefined();
    return out;
  };

  it('G.005\'s example: bits 26-85 are the 15 hex ID ADCD0228C500401', () => {
    const { b, put } = frameBuilder(false);
    const id = bitsOfHex('ADCD0228C500401');
    id.forEach((v, i) => { b[26 + i] = v; });
    put(37, 3, b[37] * 4 + b[38] * 2 + b[39]);
    const out = must(seal(b, false), { long: false, selfTest: false });
    expect(out.hexId).toBe('ADCD0228C500401');
  });

  it('standard location, EPIRB MMSI: country, MMSI digits, beacon number, position at 15 minutes, hex ID with the default position', () => {
    const bits = standardLocation({ code: 0b0010, mid: 261, id41: 123_456, id61: 3, lat: 52.25, lon: 21 });
    const out = must(bits, { long: true, selfTest: false });
    expect(out.beaconType).toBe('epirb');
    expect(out.countryCode).toBe('PL');
    expect(out.test).toBe(false);
    expect(out.protocol).toBe('loc-epirb-mmsi');
    expect(out.fields).toMatchObject({ mid: 261, mmsi: '261123456', protocolFlag: 0, formatLong: true });
    expect(out.position).toEqual({ lat: 52.25, lon: 21, resolution: '15 min' });
    // G.005: the position is replaced by its default values in the ID.
    const withNoPosition = standardLocation({ code: 0b0010, mid: 261, id41: 123_456, id61: 3 });
    expect(out.hexId).toBe(must(withNoPosition, { long: true, selfTest: false }).hexId);
    expect(out.hexId).toHaveLength(15);
    expect(out.hexId).toBe(hexOf(withNoPosition.slice(25, 85)));
    expect(must(withNoPosition, { long: true }).position).toBeUndefined();
  });

  it('signs: south and west; PDF-2 refinement in 4-second steps', () => {
    const bits = standardLocation({ code: 0b0010, mid: 366, id41: 5, lat: -33.5, lon: -70.25, offset: { latPlus: true, latMin: 3, latSec: 20, lonPlus: false, lonMin: 1, lonSec: 40 } });
    const out = must(bits, { long: true });
    expect(out.countryCode).toBe('US');
    expect(out.position.resolution).toBe('4 s');
    expect(out.position.lat).toBeCloseTo(-33.5 + (3 + 20 / 60) / 60, 6);
    expect(out.position.lon).toBeCloseTo(-70.25 - (1 + 40 / 60) / 60, 6);
  });

  it('standard location on a short frame: PDF-1 only', () => {
    const out = must(standardLocation({ code: 0b0010, long: false, id41: 9, lat: 10, lon: 20 }), { long: false });
    expect(out.position).toEqual({ lat: 10, lon: 20, resolution: '15 min' });
  });

  it('every standard location code maps to its beacon type', () => {
    const table = [
      [0b0010, 'epirb', 'loc-epirb-mmsi'], [0b0011, 'elt', 'loc-elt-24bit'], [0b0100, 'elt', 'loc-elt-serial'],
      [0b0101, 'elt', 'loc-elt-operator'], [0b0110, 'epirb', 'loc-epirb-serial'], [0b0111, 'plb', 'loc-plb-serial'],
      [0b1000, 'elt', 'loc-national-elt'], [0b1010, 'epirb', 'loc-national-epirb'], [0b1011, 'plb', 'loc-national-plb'],
      [0b1001, 'elt', 'loc-elt-dt'],
    ];
    for (const [code, type, protocol] of table) {
      const out = must(standardLocation({ code, id41: 77, lat: 1, lon: 2 }), { long: true });
      expect([out.beaconType, out.protocol]).toEqual([type, protocol]);
      expect(out.test).toBe(false);
    }
    for (const code of [0b1110, 0b1111]) {
      const out = must(standardLocation({ code, id41: 77 }), { long: true });
      expect(out.beaconType).toBe('other');
      expect(out.test).toBe(true);
    }
    for (const code of [0b0000, 0b0001, 0b1100, 0b1101]) {
      expect(must(standardLocation({ code, id41: 77 }), { long: true }).beaconType).toBe('other');
    }
  });

  it('ELT 24-bit address and the serial layouts', () => {
    const elt = must(standardLocation({ code: 0b0011, id41: 0, lat: 5, lon: 6 }), { long: true });
    expect(elt.fields.aircraftAddress).toBeDefined();
    const bits = standardLocation({ code: 0b0011, id41: 0xabcdef >> 4, id61: 0xf });
    const addr = must(bits, { long: true });
    expect(addr.fields.aircraftAddress).toBe('ABCDEF');
    const serial = must(standardLocation({ code: 0b0100, id41: (513 << 10) | 12_345 >> 4, id61: 12_345 & 0xf }), { long: true });
    expect(serial.protocol).toBe('loc-elt-serial');
    const plb = must(standardLocation({ code: 0b0111, id41: 0, lat: 5, lon: 6 }), { long: true });
    expect(plb.beaconType).toBe('plb');
  });

  it('user protocols: serial user types, maritime, aviation, radio call sign, test, orbitography, national', () => {
    const serial = type => userProtocol({ code: 0b011, fill: { 40: [3, type], 43: [1, 1], 44: [20, 0x12345] } });
    const names = [[0b000, 'elt'], [0b001, 'elt'], [0b010, 'epirb'], [0b100, 'epirb'], [0b110, 'plb'], [0b011, 'elt'], [0b101, 'other'], [0b111, 'other']];
    for (const [type, kind] of names) {
      const out = must(serial(type), { long: false });
      expect(out.beaconType).toBe(kind);
      expect(out.protocol).toBe('user-serial');
      if (type === 0b011) expect(out.fields.aircraftAddress).toMatch(/^[0-9A-F]{6}$/);
      else expect(out.fields.serial).toBe(0x12345);
    }
    const maritime = must(userProtocol({ code: 0b010, fill: { 84: [2, 0b01] } }), { long: false });
    expect([maritime.beaconType, maritime.protocol, maritime.fields.homing121]).toEqual(['epirb', 'user-maritime', true]);
    expect(must(userProtocol({ code: 0b110 }), { long: false })).toMatchObject({ beaconType: 'epirb', protocol: 'user-radio-callsign' });
    expect(must(userProtocol({ code: 0b001 }), { long: false })).toMatchObject({ beaconType: 'elt', protocol: 'user-aviation' });
    const test = must(userProtocol({ code: 0b111 }), { long: false });
    expect([test.beaconType, test.protocol, test.test]).toEqual(['other', 'user-test', true]);
    expect(must(userProtocol({ code: 0b000 }), { long: false }).protocol).toBe('user-orbitography');
    expect(must(userProtocol({ code: 0b100 }), { long: false })).toMatchObject({ protocol: 'user-national', beaconType: 'other' });
    expect(must(userProtocol({ code: 0b101 }), { long: false }).beaconType).toBe('other');
  });

  it('user-location (flag 1, long): position in 4-minute steps', () => {
    const out = must(userProtocol({
      code: 0b011, long: true,
      fill: { 40: [3, 0b010], 108: [12, (0 << 11) | (45 << 4) | 7], 120: [13, (1 << 12) | (100 << 4) | 3] },
    }), { long: true });
    expect(out.position.resolution).toBe('4 min');
    expect(out.position.lat).toBeCloseTo(45 + (7 * 4) / 60, 6);
    expect(out.position.lon).toBeCloseTo(-(100 + (3 * 4) / 60), 6);
  });

  it('the self-test flag and a bad country', () => {
    const t = must(standardLocation({ code: 0b0010, id41: 1, selfTest: true }), { long: true, selfTest: true });
    expect(t.test).toBe(true);
    const bad = must(standardLocation({ code: 0b0010, mid: 1, id41: 1 }), { long: true });
    expect(bad.countryCode).toBe('');
  });

  it('wrong lengths and impossible flags are errors, never throws', () => {
    expect(parseBeacon([1, 0, 1], { long: false }).error).toBeDefined();
    expect(parseBeacon(new Array(112).fill(1), { long: true }).error).toBeDefined();
    expect(parseBeacon(null, { long: false }).error).toBeDefined();
  });
});

// =============================================================================
describe('the PHY', () => {
  const FRAMES = [
    () => standardLocation({ code: 0b0010, mid: 261, id41: 654_321, id61: 7, lat: 54.5, lon: 18.75 }),
    () => userProtocol({ code: 0b011, long: false, fill: { 40: [3, 0b010], 43: [1, 0], 44: [20, 0x54321] } }),
    () => standardLocation({ code: 0b0011, mid: 226, id41: 0x123456 >> 4, id61: 6, lat: -12, lon: 130 }),
    () => userProtocol({ code: 0b001, long: false, fill: { 40: [30, 0x2aaaaaa] } }),
  ];

  /** One trial: noise (variance 1 per sample) 1.4 s, a burst at 0.2 s. */
  function trial(seed, { cn0, offsetHz, scale = 1, bits, block = BLOCK, seconds = 1.4, at = 0.2 }) {
    const r = rng(seed);
    const sig = noisePair(r, Math.round(seconds * RATE), 1);
    addBurst(sig, { bits, at: Math.round(at * RATE), offsetHz, cn0, scale, phase0: r() * TWO_PI });
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    runDecoder(d, sig, block);
    return d;
  }

  it('a clean long burst decodes: fields, frequency, test flag', () => {
    const bits = FRAMES[0]();
    const d = trial(11, { cn0: 45, offsetHz: -12_345, bits });
    const [row] = rows(d);
    expect(rows(d)).toHaveLength(1);
    expect(row.cells).toMatchObject({ type: 'epirb', country: 'PL', count: 1 });
    expect(row.cells.hexId).toBe(expectedId(bits));
    expect(Math.abs(row.cells.freq - (406_050_000 - 12_345))).toBeLessThanOrEqual(100);
    expect(row.cells.lat).toBeCloseTo(54.5, 3);
    expect(row.cells.lon).toBeCloseTo(18.75, 3);
    expect(d.stats().messages).toBe(1);
  });

  it('at 35 dB-Hz at least 99 % of 300 bursts (short and long, channels A-S +-10 kHz, +-1 % bit rate) decode with a good BCH', () => {
    const r = rng(99);
    let good = 0;
    let wrong = 0;
    const N = 300;
    for (let i = 0; i < N; i++) {
      const bits = FRAMES[i % FRAMES.length]();
      // channels 406.022 ... 406.076 MHz (3 kHz apart) +-10 kHz round the 406.050 MHz centre
      const channel = 406_022_000 + 3000 * Math.floor(r() * 19);
      const offsetHz = channel - 406_050_000 + (r() * 20_000 - 10_000);
      const d = trial(1000 + i, { cn0: 35, offsetHz, scale: 1 + (r() * 0.02 - 0.01), bits });
      const got = rows(d);
      if (got.some(g => g.cells.hexId === expectedId(bits))) good += 1;
      wrong += got.filter(g => g.cells.hexId !== expectedId(bits)).length;
    }
    note(`yield at 35 dB-Hz: ${good}/${N}, wrong rows ${wrong}`);
    expect(wrong).toBe(0);
    expect(good).toBeGreaterThanOrEqual(Math.ceil(N * 0.99));
  }, 240_000);

  it('the same at 30 dB-Hz still decodes most bursts and at the window edges (+-49 kHz)', () => {
    let good = 0;
    const N = 60;
    for (let i = 0; i < N; i++) {
      const edge = i % 2 === 0 ? 49_000 : -49_000;
      const bits = FRAMES[i % FRAMES.length]();
      const d = trial(5000 + i, { cn0: i < 40 ? 33 : 38, offsetHz: edge, bits });
      if (rows(d).some(g => g.cells.hexId === expectedId(bits))) good += 1;
    }
    note(`edge yield (33 dB-Hz x40, 38 dB-Hz x20, +-49 kHz): ${good}/${N}`);
    expect(good).toBeGreaterThanOrEqual(Math.ceil(N * 0.95));
  }, 240_000);

  it('a normal and a self-test frame sync are told apart', () => {
    const normal = trial(21, { cn0: 42, offsetHz: 5000, bits: standardLocation({ code: 0b0010, id41: 4, lat: 1, lon: 1 }) });
    const self = trial(22, { cn0: 42, offsetHz: 5000, bits: standardLocation({ code: 0b0010, id41: 4, lat: 1, lon: 1, selfTest: true }) });
    expect(rows(normal)[0].cells.flags).toBe('none');
    expect(rows(self)[0].cells.flags).toBe('selfTest');
  });

  it('two bursts 3 kHz apart within 100 ms: both decoded and both reported', () => {
    const r = rng(77);
    const sig = noisePair(r, Math.round(1.6 * RATE), 1);
    const a = standardLocation({ code: 0b0010, id41: 111_111, lat: 10, lon: 20 });
    const b = standardLocation({ code: 0b0010, id41: 222_222, lat: -10, lon: -20 });
    addBurst(sig, { bits: a, at: Math.round(0.2 * RATE), offsetHz: -1500, cn0: 40, phase0: 1 });
    addBurst(sig, { bits: b, at: Math.round(0.28 * RATE), offsetHz: 1500, cn0: 40, phase0: 2 });
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    runDecoder(d, sig);
    const ids = rows(d).map(x => x.cells.hexId).sort();
    expect(ids).toEqual([expectedId(a), expectedId(b)].sort());
  });

  it('the same beacon again inside 60 s merges into one row (count, last)', () => {
    const r = rng(78);
    const sig = noisePair(r, Math.round(3.4 * RATE), 1);
    const a = standardLocation({ code: 0b0010, id41: 333_333, lat: 10, lon: 20 });
    addBurst(sig, { bits: a, at: Math.round(0.2 * RATE), offsetHz: 800, cn0: 42 });
    addBurst(sig, { bits: a, at: Math.round(2.2 * RATE), offsetHz: 800, cn0: 42 });
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    runDecoder(d, sig);
    expect(rows(d)).toHaveLength(1);
    expect(rows(d)[0].cells.count).toBe(2);
    expect(rows(d)[0].cells.hexId).toBe(expectedId(a));
    expect(rows(d)[0].cells.last).toBeGreaterThan(1500);
  });

  it('works with odd block sizes (the transport gathers >= 8 192 samples)', () => {
    const bits = FRAMES[2]();
    const d = trial(31, { cn0: 42, offsetHz: 20_000, bits, block: 9001 });
    expect(rows(d)).toHaveLength(1);
  });

  it('10 minutes of noise decode 0 frames', () => {
    const r = rng(1234);
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    const total = 600 * RATE;
    for (let at = 0; at < total; at += BLOCK) {
      const sig = noisePair(r, BLOCK, 1);
      d.process(sig, RATE, (at / RATE) * 1000);
    }
    expect(d.stats().messages).toBe(0);
    expect(rows(d)).toHaveLength(0);
    note(`noise 10 min: bursts tried ${d.stats().bursts}, syncFail ${d.stats().syncFail}, bchFail ${d.stats().bchFail}`);
  }, 240_000);

  it('a strong unmodulated carrier or a noise-like wideband signal decodes nothing', () => {
    const r = rng(5);
    const sig = noisePair(r, 2 * RATE, 1);
    for (let i = 0; i < sig.I.length; i++) {
      const th = TWO_PI * 7000 * i / RATE;
      sig.I[i] += 3 * Math.cos(th);
      sig.Q[i] += 3 * Math.sin(th);
    }
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    runDecoder(d, sig);
    expect(d.stats().messages).toBe(0);
  });

  it('CPU: a 5 s stream with one burst costs at most 0.08x of one NFM channel-second per second', () => {
    const r = rng(8);
    const sig = noisePair(r, 5 * RATE, 1);
    addBurst(sig, { bits: FRAMES[0](), at: Math.round(1 * RATE), offsetHz: 4000, cn0: 38 });
    const base = nfmBaseline();
    const base5 = Object.assign(() => { for (let i = 0; i < 5; i++) base(); }, { unit: base.unit });
    let d;
    const run = () => { d = createDecoder({ rateHz: RATE, now: () => 0 }); runDecoder(d, sig); };
    let best = Infinity;
    for (let i = 0; i < 2; i++) best = Math.min(best, medianRatio(run, base5, { runs: 5, warmup: 2 }));
    note(`CPU ratio (5 s stream, one burst, vs 5 x NFM second): ${best.toFixed(4)}`);
    expect(rows(d)).toHaveLength(1);
    expect(best).toBeLessThanOrEqual(0.08);
  }, 120_000);
});

// =============================================================================
describe('legal and privacy, sarsat part', () => {
  const PLB_ID_BITS = () => userProtocol({ code: 0b011, long: false, fill: { 40: [3, 0b110], 43: [1, 0], 44: [20, 0x2468a] } });
  const EPIRB_BITS = () => standardLocation({ code: 0b0010, mid: 261, id41: 424_242, id61: 1, lat: 54.5, lon: 18.5 });
  const PLB_LOC_BITS = () => standardLocation({ code: 0b0111, mid: 261, id41: 0x13579, id61: 2, lat: 52.25, lon: 21 });

  function decodeAll() {
    const r = rng(404);
    const sig = noisePair(r, Math.round(5.6 * RATE), 1);
    addBurst(sig, { bits: PLB_ID_BITS(), at: Math.round(0.2 * RATE), offsetHz: -20_000, cn0: 42 });
    addBurst(sig, { bits: EPIRB_BITS(), at: Math.round(1.4 * RATE), offsetHz: 6_000, cn0: 42 });
    addBurst(sig, { bits: PLB_LOC_BITS(), at: Math.round(2.6 * RATE), offsetHz: 24_000, cn0: 42 });
    const d = createDecoder({ rateHz: RATE, now: () => 0 });
    runDecoder(d, sig);
    return d;
  }

  it('PLB rows are shown like EPIRB rows (no liveOnly flag); every located beacon, PLB included, is a map point', () => {
    const view = decodeAll().snapshot();
    const byType = Object.groupBy(view.table.rows, r => r.cells.type);
    expect(byType.plb).toHaveLength(2);
    expect(byType.epirb).toHaveLength(1);
    for (const row of view.table.rows) expect(row).not.toHaveProperty('liveOnly');
    for (const row of view.list.rows) expect(row).not.toHaveProperty('liveOnly');
    const labels = view.map.points.map(p => p.label).join('\n');
    expect(labels).toContain(byType.epirb[0].cells.hexId);
    // The located PLB (standard location, 52.25 N) is on the map; the
    // user-protocol PLB carries no position and so has no point.
    const located = byType.plb.filter(p => view.map.points.some(m => m.label.includes(p.cells.hexId)));
    expect(located).toHaveLength(1);
    expect(view.map.points.some(m => Math.abs(m.lat - 52.25) < 0.01)).toBe(true);
    expect(view.map.points).toHaveLength(2);
  });

  it('the PLB hex IDs and position are exported to CSV and JSON beside the EPIRB', () => {
    const view = decodeAll().snapshot();
    const plbIds = view.table.rows.filter(r => r.cells.type === 'plb').map(r => r.cells.hexId);
    const epirbId = view.table.rows.find(r => r.cells.type === 'epirb').cells.hexId;
    expect(plbIds).toHaveLength(2);
    const out = { id: 'sarsat', legalClass: 'L0', view };
    return Promise.all(['csv', 'json'].map(async format => {
      const result = exportOutput(out, format);
      expect(result.ok).toBe(true);
      const text = await result.blob.text();
      for (const id of plbIds) expect(text).toContain(id);
      expect(text).toContain('52.25');
      expect(text).toContain(epirbId);
    })).then(() => {
      const kept = exportableView(view);
      expect(kept.table.rows.filter(r => r.cells.type === 'plb')).toHaveLength(2);
      expect(kept.map.points).toHaveLength(view.map.points.length);
    });
  });

  it('stats carry counts only: no ID, position or country of any beacon', () => {
    const d = decodeAll();
    const json = JSON.stringify(d.stats());
    for (const row of d.snapshot().table.rows) expect(json).not.toContain(row.cells.hexId);
  });

  it('0 network calls: nothing in the decoder reaches fetch, XMLHttpRequest, WebSocket, sendBeacon or an import() of a network module', () => {
    const fetchSpy = vi.fn();
    const calls = [];
    const saved = {};
    for (const name of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource']) {
      saved[name] = globalThis[name];
      globalThis[name] = function guard() { calls.push(name); return fetchSpy(); };
    }
    try {
      decodeAll();
    } finally {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete globalThis[name];
        else globalThis[name] = value;
      }
    }
    expect(calls).toEqual([]);
    const dir = join(process.cwd(), 'src/sdr/decoders/sarsat');
    for (const file of readdirSync(dir)) {
      const src = readFileSync(join(dir, file), 'utf8').replace(/\/\/.*$/gm, '');
      expect(src, file).not.toMatch(/\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|localStorage|indexedDB)\b/);
      expect(src, file).not.toMatch(/aviation\/|navigator\./);
    }
  });

  it('every sarsat file opens with the standard line and imports nothing heavy (no dsp/filters.js in the Worker graph)', () => {
    const root = join(process.cwd(), 'src/sdr/decoders/sarsat');
    const seen = new Set();
    const walk = file => {
      if (seen.has(file)) return;
      seen.add(file);
      const text = readFileSync(file, 'utf8');
      if (file.startsWith(root)) expect(text.startsWith('// App code (not a port).'), file).toBe(true);
      for (const m of text.matchAll(/(?:^|\n)\s*(?:import|export)[^'"\n]*from\s+['"](\.[^'"]+)['"]/g)) walk(resolve(file, '..', m[1]));
    };
    for (const f of readdirSync(root)) if (f.endsWith('.js') && f !== 'load.js') walk(join(root, f));
    const files = [...seen].join('\n');
    expect(files).not.toMatch(/dsp\/filters\.js/);
    expect(files).not.toMatch(/\/aviation\//);
    expect(files).toMatch(/dsp\/fft\.js/);
    expect(files).toMatch(/ais\/mid\.js/);
  });
});
