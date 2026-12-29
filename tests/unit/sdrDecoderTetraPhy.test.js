// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The TETRA PHY, BSCH/SYSINFO
// and cells on IQ at 72 kS/s. The signals are built HERE from the clean-room
// specifications (nothing from src/sdr/decoders): the π/4-DQPSK phase path, the
// RCPC mother code, puncturing, interleaving, the LFSR scrambler and the
// SRRC pulse (α = 0.35), plus a carrier offset and noise. The FCS and the
// RM(30,14) codewords come from src/sdr/decoders/tetra/codes.js: both are
// the units, pinned exhaustively by tests/unit/sdrFecTetra.test.js, so
// reusing them here checks MY chains (training, clock, parsing, rows).
// The tetraGen replaces these builders for the e2e scenario.
import { describe, expect, it } from 'vitest';
import { createDecoder, parseAach } from '@/sdr/decoders/tetra/decoder.js';
import { ACQ_BINS, createIqFilter, srrcTaps, wrapPi } from '@/sdr/decoders/tetra/dqpsk.js';
import { ACQ_MAX_ERRORS, ACQ_SYMBOL_TOL, bschTn, IDEALS_Y, idealsOf, searchMasks, symbolMask, TRAIN_N, TRAIN_Y } from '@/sdr/decoders/tetra/bursts.js';
import { decodeBschBlock, extendedColourCode, isVdSync, parseSync } from '@/sdr/decoders/tetra/bsch.js';
import { carrierHz, decodeSysinfoBlock, decodeSysinfoSoftParsed, parseSysinfo } from '@/sdr/decoders/tetra/sysinfo.js';
import { decodeBschSoftParsed } from '@/sdr/decoders/tetra/bsch.js';
import { RM_30_14, scramblingBits, tetraFcs } from '@/sdr/decoders/tetra/codes.js';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const bitsOfHex = (hex, count) => {
  const out = new Uint8Array(count);
  for (let i = 0; i < count; i++) out[i] = (parseInt(hex[i >> 2], 16) >> (3 - (i & 3))) & 1;
  return out;
};
const hexOfBits = bits => {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) {
    let v = 0;
    for (let j = 0; j < 4; j++) v = (v << 1) | (bits[i + j] ?? 0);
    s += v.toString(16).toUpperCase();
  }
  return s;
};
const randBits = (r, n) => Uint8Array.from({ length: n }, () => (r() < 0.5 ? 0 : 1));
const intBits = (v, n) => Uint8Array.from({ length: n }, (_, i) => (v >> (n - 1 - i)) & 1);
const bitsInt = bits => bits.reduce((v, b) => (v << 1) | b, 0) >>> 0;

// --- Local encoders, written from the spec equations (test side) -------------
// RCPC mother code (EN 300 392-2): G rows as D polynomials, repo integers.
const G_ROWS = [0b11001, 0b10111, 0b11101, 0b11011]; // G1..G4
const parity = v => {
  let x = v;
  x ^= x >> 16; x ^= x >> 8; x ^= x >> 4; x ^= x >> 2; x ^= x >> 1;
  return x & 1;
};
function rcpcEncode(type2) {
  const out = [];
  let reg = 0;
  for (const b of type2) {
    reg = ((reg >> 1) | (b << 4)) & 0x1f;
    for (const p of G_ROWS) out.push(parity(reg & p));
  }
  return out;
}
// Puncturing (EN 300 392-2, eq. 8.7): b3(j) = V(k), k = 8·((i−1) div t) +
// P(i − t·((i−1) div t)), 1-based; the TCH rates slip by (j−1) div `every`.
function punctureLocal(V, t, P, every = Infinity) {
  const out = [];
  for (let j = 1; ; j++) {
    const i = Number.isFinite(every) ? j + Math.floor((j - 1) / every) : j;
    const k = 8 * Math.floor((i - 1) / t) + (P[(i - 1) % t] - 1);
    if (k >= V.length) break;
    out.push(V[k]);
  }
  return out;
}
// Interleaver (EN 300 392-2): b4(k) = b3(i), k = 1 + ((a·i) mod K).
function interleaveLocal(b3, K, a) {
  const out = new Array(K);
  for (let i = 0; i < K; i++) out[(a * (i + 1)) % K] = b3[i];
  return out;
}
// Scrambler (EN 300 392-2): the 32-stage recurrence, direct implementation.
const SCRAM_TAPS = [1, 2, 4, 5, 7, 8, 10, 11, 12, 16, 22, 23, 26, 32];
function scramblerLocal(e30, length) {
  const p = new Map();
  p.set(-31, 1); p.set(-30, 1);
  // p(k) = e(1−k) for k = −29 … 0: p(0) = e(1), …, p(−29) = e(30) (EN 300 392-2).
  for (let m = -29; m <= 0; m++) p.set(m, e30[-m]);
  const out = [];
  for (let k = 1; k <= length; k++) {
    let v = 0;
    for (const u of SCRAM_TAPS) v ^= p.get(k - u);
    p.set(k, v);
    out.push(v);
  }
  return out;
}
// e(1) first, 30 bits. e30[-29..0] = e(30)..e(1): index 29+m holds e(30+m).
// The mapping MCC(10)+MNC(14)+colour(6), each MSB first, is EN 300 392-2
// V3.8.1 figure 23.5 (p. 810).
const eOf = (mcc, mnc, colour) => [...intBits(mcc, 10), ...intBits(mnc, 14), ...intBits(colour, 6)];
// RM(30,14) (EN 300 392-2): the printed matrix (EN 300 392-2 V3.8.1 p. 130,
// equation 8.13, re-read from the rendered page), test-side copy.
const RM_P = [
  '1001101101100000', '0010110111100000', '1111110000100000', '1110000000111100',
  '1001100000111010', '0101010000110110', '0010110000101110', '1111111111011111',
  '1000001100111001', '0100001010110101', '0010000110101101', '0001001001110011',
  '0000100101101011', '0000010011100111',
];
function rmEncodeLocal(data14) {
  const par = new Array(16).fill(0);
  for (let j = 0; j < 14; j++) if (data14[j]) for (let c = 0; c < 16; c++) par[c] ^= +RM_P[j][c];
  return [...data14, ...par];
}

// --- Worked vectors (EN 300 392-2) -----------------
// SYNC type-1 block (worked layout, made-up values).
const SYNC_BITS = bitsOfHex('304082004800039', 60);
// AACH type-1 bits (worked decode): header 00, UM-r, UM-c.
const AACH_BITS = Uint8Array.from([0, 0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0]);

function syncInfoFor(tn, fn, mn) {
  const out = Uint8Array.from(SYNC_BITS);
  const put = (v, at, n) => { for (let i = 0; i < n; i++) out[at + i] = (v >> (n - 1 - i)) & 1; };
  put(tn - 1, 10, 2); put(fn, 12, 5); put(mn, 17, 6);
  return out;
}
// SYSINFO per table 21.65 (EN 300 392-2 V3.8.1 p. 697–698):
// MAC PDU type 10, broadcast type 00, main carrier at bit 4, …, optional
// field at 62, D-MLE-SYSINFO (LA, subscriber class, BS service details) at
// 82. The encryption service is the 11th of the 12 service bits (table
// 18.26), value 0b10; 0x121 sets neither it nor its neighbour bits.
function sysinfoFor({ main, band, offset, duplex, reverse, la, subClass, enc, hyper = 0xabcd, optional = 0xabcde, macType = 0b10, broadcastType = 0 }) {
  const out = new Uint8Array(124);
  const put = (v, at, n) => { for (let i = 0; i < n; i++) out[at + i] = (v >> (n - 1 - i)) & 1; };
  put(macType, 0, 2); put(broadcastType, 2, 2);
  put(main, 4, 12); put(band, 16, 4); put(offset, 20, 2);
  put(duplex, 22, 3); put(reverse, 25, 1); put(1, 26, 2); put(4, 28, 3);
  put(6, 31, 4); put(9, 35, 4); put(7, 39, 4); put(1, 43, 1);
  put(hyper, 44, 16); put(0b10, 60, 2); put(optional, 62, 20);
  put(la, 82, 14); put(subClass, 96, 16); put((enc ? 0b10 : 0) | 0x121, 112, 12);
  return out;
}
// A 124- or 60-bit info block through its π/4 chain (EN 300 392-2) to type-5.
function encodeBlock(info, K, a, e) {
  const fcs = tetraFcs(info);
  // The 16 FCS bits follow the info f(15) first (EN 300 392-2): LSB-first.
  const withFcs = [...info, ...Uint8Array.from({ length: 16 }, (_, i) => (fcs >> i) & 1)];
  const type2 = [...withFcs, 0, 0, 0, 0];
  const V = rcpcEncode(type2);
  const type3 = punctureLocal(V, 3, [1, 2, 5]);
  const type4 = interleaveLocal(type3, K, a);
  const p = scramblerLocal(e, K);
  return Uint8Array.from(type4.map((b, i) => b ^ p[i]));
}

describe('TETRA PHY units (EN 300 392-2)', () => {
  it('the centre-training path: n through the dibit map', () => {
    const ideals = idealsOf(Uint8Array.from(TRAIN_N, c => +c));
    const deg = [...ideals].map(a => Math.round((a * 180) / Math.PI));
    expect(deg).toEqual([-135, 135, 45, 45, -135, -45, -45, 135, -135, -45, 45]);
  });

  it('the sync training hex: y = 0xC19CE9C19C + 2 pad zeros', () => {
    expect(hexOfBits(Uint8Array.from(TRAIN_Y, c => +c))).toBe('C19CE9C19C');
  });

  it('the BSCH slot arithmetic: TN = 4 − (MN + 1) mod 4', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(bschTn)).toEqual([2, 1, 4, 3, 2, 1, 4, 3]);
  });

  it('the local RCPC encoder reproduces the worked vector 0xFB91235491D8CA04', () => {
    const b2 = Uint8Array.from('1011001011100011', c => +c);
    expect(hexOfBits(rcpcEncode([...b2]))).toBe('FB91235491D8CA04');
  });

  it('the local puncture keeps the specified positions (2/3: 1,2,5 per 8)', () => {
    const V = Array.from({ length: 320 }, (_, i) => i);
    const kept = punctureLocal(V, 3, [1, 2, 5]);
    expect(kept.length).toBe(120);
    expect(kept.slice(0, 6)).toEqual([0, 1, 4, 8, 9, 12]);
  });

  it('the local scrambler reproduces the worked BSCH prefix 0xBFF4F19AC047A2A', () => {
    const p = scramblerLocal(new Array(30).fill(0), 60);
    expect(hexOfBits(p)).toBe('BFF4F19AC047A2A');
    // …and the src sequence with it (the exhaustively pinned unit).
    expect(hexOfBits([...scramblingBits(new Uint8Array(30), 60)])).toBe('BFF4F19AC047A2A');
  });

  it('the local RM encoder reproduces the worked parity 1100000100100001', () => {
    const data = Uint8Array.from('10110010011010', c => +c);
    expect(rmEncodeLocal([...data]).slice(14).join('')).toBe('1100000100100001');
    // …and the src codeword with it (the exhaustively pinned unit): 0xB26B0484.
    const word = parseInt('101100100110101100000100100001', 2);
    expect(RM_30_14.encode(bitsInt(data))).toBe(word);
    expect(hexOfBits(Uint8Array.from({ length: 30 }, (_, i) => (word >>> (29 - i)) & 1))).toBe('B26B0484');
  });

  it('the FCS of the worked SYNC block is 0x2612, sent f(15)-first as 0x4864', () => {
    expect(tetraFcs(SYNC_BITS)).toBe(0x2612);
    // f(15) first = the integer's bits LSB-first: the spec's sent order.
    const fcs = Uint8Array.from({ length: 16 }, (_, i) => (0x2612 >> i) & 1);
    expect(hexOfBits(fcs)).toBe('4864'); // "sent as 0100100001100100"
  });

  it('parseSync reads the worked layout field-exact', () => {
    const s = parseSync(SYNC_BITS);
    expect(s).toMatchObject({
      systemCode: 0b0011, colourCode: 0b000001, tn: 1, fn: 1, mn: 1,
      sharingMode: 0, tsReserved: 0, dtx: 0, frame18Ext: 0,
    });
    expect(s.mleSync).toMatchObject({ mcc: 0b0010010000, mnc: 0b00000000000001, neighbourBroadcast: 0b11, cellLoad: 0, lateEntry: 1 });
  });

  it('figure 23.5 (p. 810): e(1..10) = MCC, e(11..24) = MNC, e(25..30) = colour code, MSB first', () => {
    // MCC 262 = 0b0100000110, MNC 1234 = 0b00010011010010, colour 45 = 0b101101.
    const e = extendedColourCode({ mcc: 262, mnc: 1234, colour: 45 });
    expect([...e].join('')).toBe('0100000110' + '00010011010010' + '101101');
    expect(e[0]).toBe((262 >> 9) & 1); // e(1) = MSB of the MCC
    expect(e[10]).toBe((1234 >> 13) & 1); // e(11) = MSB of the MNC
    expect(e[24]).toBe((45 >> 5) & 1); // e(25) = MSB of the colour code
    // Colour code 000000 is the pre-defined scrambling: all 30 bits zero
    // (table 21.76 note 1), whatever the MCC/MNC.
    expect([...extendedColourCode({ mcc: 262, mnc: 1234, colour: 0 })].every(b => b === 0)).toBe(true);
  });

  it('a SYNC with reserved counters or a non-V+D system code is refused (table 21.76)', () => {
    const ok = parseSync(syncInfoFor(2, 18, 3));
    expect(isVdSync(ok)).toBe(true);
    expect(isVdSync({ ...ok, fn: 0 })).toBe(false);
    expect(isVdSync({ ...ok, fn: 19 })).toBe(false);
    expect(isVdSync({ ...ok, mn: 0 })).toBe(false);
    expect(isVdSync({ ...ok, mn: 61 })).toBe(false);
    expect(isVdSync({ ...ok, systemCode: 0b1010 })).toBe(false);
    // Through the soft decoder: FN 0 passes the FCS but never seeds the clock.
    const bad = syncInfoFor(2, 0, 3);
    const sb = encodeBlock(bad, 120, 11, new Array(30).fill(0));
    expect(decodeBschBlock(sb).ok).toBe(true);
    expect(decodeBschSoftParsed(Int8Array.from(sb, b => (b ? 100 : -100)))).toEqual({ ok: false, sync: null });
  });

  it('decodeBschBlock takes a locally-built SB block-1 (and survives 2-bit errors)', () => {
    const e = new Array(30).fill(0);
    const type5 = encodeBlock(syncInfoFor(2, 18, 3), 120, 11, e);
    expect(decodeBschBlock(type5)).toMatchObject({ ok: true });
    expect(parseSync(decodeBschBlock(type5).info)).toMatchObject({ tn: 2, fn: 18, mn: 3 });
    const noisy = Uint8Array.from(type5);
    noisy[7] ^= 1; noisy[100] ^= 1;
    expect(decodeBschBlock(noisy).ok).toBe(true);
  });

  it('decodeSysinfoBlock takes a locally-built FN18 block-2 (and 2-bit errors)', () => {
    const e = eOf(0b0010010000, 1, 1);
    const info = sysinfoFor({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0, la: 0x1a2b, subClass: 0x55aa, enc: true });
    const type5 = encodeBlock(info, 216, 101, e);
    const { ok, info: back } = decodeSysinfoBlock(type5, Uint8Array.from(e));
    expect(ok).toBe(true);
    expect(parseSysinfo(back)).toMatchObject({
      macType: 0b10,
      broadcastType: 0,
      carrier: { main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0 },
      optionalFlag: 0b10,
      optional: 0xabcde,
      hyperOrCck: 0xabcd,
      mleSysinfo: expect.objectContaining({ la: 0x1a2b, subscriberClass: 0x55aa, encAvailable: true }),
    });
    const noisy = Uint8Array.from(type5);
    noisy[3] ^= 1; noisy[200] ^= 1;
    expect(decodeSysinfoBlock(noisy, Uint8Array.from(e)).ok).toBe(true);
  });

  it('parseAach reads the worked bits: header 00, UM-r, UM-c', () => {
    expect(parseAach(AACH_BITS)).toEqual({ header: 0, field1: 0b000011, field2: 0b000010 });
  });

  it('soft-input variants take locally-built vectors', () => {
    const sb = encodeBlock(syncInfoFor(2, 18, 3), 120, 11, new Array(30).fill(0));
    const sbSoft = Int8Array.from(sb, b => (b === 1 ? 100 : -100));
    expect(decodeBschSoftParsed(sbSoft).ok).toBe(true);
    const e = Uint8Array.from(eOf(0b0010010000, 1, 1));
    const info = sysinfoFor({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0, la: 0x1a2b, subClass: 0x55aa, enc: true });
    const blk = encodeBlock(info, 216, 101, [...e]);
    const blkSoft = Int8Array.from(blk, b => (b === 1 ? 60 : -60));
    const r = decodeSysinfoSoftParsed(blkSoft, e);
    expect(r.ok).toBe(true);
  });

  it('carrierHz: TS 100 392-15 annex A.1 (band 3, carrier 3600, offset 11, duplex 000) is 390.0125 / 380.0125 MHz', () => {
    const a1 = { main: 3600, band: 3, offset: 3, duplex: 0, reverse: 0 };
    expect(carrierHz(a1)).toEqual({ downlinkHz: 390_012_500, uplinkHz: 380_012_500 });
    // Reverse operation: uplink above downlink by the same spacing.
    const rev = carrierHz({ ...a1, reverse: 1 });
    expect(rev.downlinkHz).toBe(390_012_500);
    expect(rev.uplinkHz - rev.downlinkHz).toBe(10_000_000);
  });

  it('carrierHz: reserved bands give null, reserved/other-means duplex values a null uplink only', () => {
    for (const band of [0, 10, 11, 12, 13, 14, 15]) expect(carrierHz({ main: 100, band, offset: 0, duplex: 0, reverse: 0 })).toBe(null);
    // Band 1 has no duplex value 011 (note 1), and 111 means "other means" (note 3).
    for (const duplex of [3, 7]) {
      const hz = carrierHz({ main: 100, band: 1, offset: 0, duplex, reverse: 0 });
      expect(hz.downlinkHz).toBe(100_000_000 + 100 * 25_000);
      expect(hz.uplinkHz).toBe(null);
    }
    // Every defined band: base = band × 100 MHz, downlink grows 25 kHz a carrier.
    for (let band = 1; band <= 9; band++) {
      const a = carrierHz({ main: 10, band, offset: 0, duplex: 2, reverse: 0 });
      const b = carrierHz({ main: 11, band, offset: 0, duplex: 2, reverse: 0 });
      expect(a.downlinkHz).toBe(band * 100_000_000 + 250_000);
      expect(b.downlinkHz - a.downlinkHz).toBe(25_000);
      expect(a.uplinkHz).toBe(a.downlinkHz); // 010 = 0 MHz in every defined band (table 2)
    }
    // The offsets: 0, +6.25, −6.25, +12.5 kHz.
    const base = { main: 100, band: 4, duplex: 0, reverse: 0 };
    expect([0, 1, 2, 3].map(offset => carrierHz({ ...base, offset }).downlinkHz - carrierHz({ ...base, offset: 0 }).downlinkHz))
      .toEqual([0, 6250, -6250, 12500]);
  });

  it('a block that passes the FCS but is not a SYSINFO is not taken as one (table 21.65 type check)', () => {
    const e = eOf(0b0010010000, 1, 1);
    for (const [macType, broadcastType] of [[0, 0], [1, 0], [3, 0], [2, 1], [2, 2], [2, 3]]) {
      const info = sysinfoFor({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0, la: 0x1a2b, subClass: 0x55aa, enc: false, macType, broadcastType });
      const r = decodeSysinfoSoftParsed(Int8Array.from(encodeBlock(info, 216, 101, e), b => (b ? 60 : -60)), Uint8Array.from(e));
      expect(r).toMatchObject({ ok: false, other: true, sysinfo: null });
      expect(parseSysinfo(info)).toBe(null);
    }
  });

  it('the encryption service is the 11th of the 12 BS service details (table 18.26)', () => {
    for (const enc of [false, true]) {
      // Every other service bit set: only bit 1 (the 11th sent) may move encAvailable.
      const info = sysinfoFor({ main: 1, band: 3, offset: 0, duplex: 0, reverse: 0, la: 1, subClass: 1, enc: false });
      for (let i = 112; i < 124; i++) info[i] = 1;
      info[122] = enc ? 1 : 0;
      expect(parseSysinfo(info).mleSysinfo.encAvailable).toBe(enc);
    }
  });
});

// --- IQ signal builder (test side, from EN 300 392-2) -----------------------
// Dibit → phase step (EN 300 392-2 table 5.1); the whole plan walks one
// continuous phase path from S(0) = 1 (continuous downlink).
const DPHI = { '11': -0.75 * Math.PI, '01': 0.75 * Math.PI, '00': 0.25 * Math.PI, '10': -0.25 * Math.PI };
/** Textbook SRRC (α = 0.35) at x symbol periods. */
function srrcT(x) {
  const a = 0.35;
  if (Math.abs(x) < 1e-9) return 1 - a + (4 * a) / Math.PI;
  if (Math.abs(Math.abs(x) - 1 / (4 * a)) < 1e-9) {
    return (a / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * a)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * a)));
  }
  return (Math.sin(Math.PI * x * (1 - a)) + 4 * a * x * Math.cos(Math.PI * x * (1 + a))) / (Math.PI * x * (1 - (4 * a * x) ** 2));
}
// One multiframe plan: 18 frames × 4 slots of 510-bit bursts. The SB sits on
// FN18 at TN = 4 − (MN + 1) mod 4 (EN 300 392-2); every other slot is an NDB
// with centre training sequence 1. SB block 1 = BSCH, block 2 = BNCH
// (SYSINFO); NDB blocks are random except the AACH, which is always valid.
function buildPlan({ multiframes = 2, mn0 = 1, seed = 7, sysinfo = null, mcc = 0b0010010000, mnc = 1, colour = 1, aachFor = null }) {
  const r = rng(seed);
  const slots = [];
  const e = [...intBits(mcc, 10), ...intBits(mnc, 14), ...intBits(colour, 6)];
  const sysinfoInfo = sysinfo ?? sysinfoFor({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0, la: 0x1a2b, subClass: 0x55aa, enc: false });
  const sysinfoType5 = encodeBlock(sysinfoInfo, 216, 101, e);
  const aachWord = rmEncodeLocal([...AACH_BITS]);
  const aachP = scramblerLocal(e, 30);
  const aachType5 = Uint8Array.from(aachWord.map((b, i) => b ^ aachP[i]));
  const Y = Uint8Array.from(TRAIN_Y, c => +c);
  const N = Uint8Array.from(TRAIN_N, c => +c);
  const Q3 = Uint8Array.from('101101110000011010111101', c => +c);
  const put = (burst, bits, at) => { for (let i = 0; i < bits.length; i++) burst[at + i] = bits[i]; return burst; };
  for (let m = 0; m < multiframes; m++) {
    const mn = mn0 + m;
    const sbTn = bschTn(mn);
    for (let fn = 1; fn <= 18; fn++) {
      for (let tn = 1; tn <= 4; tn++) {
        const isSB = fn === 18 && tn === sbTn;
        const burst = new Uint8Array(510);
        put(burst, Q3.slice(11), 0); // q11…q22
        if (isSB) {
          const sb120 = encodeBlock(syncInfoFor(tn, fn, mn), 120, 11, new Array(30).fill(0));
          put(burst, sb120, 94);
          put(burst, Y, 214);
          put(burst, aachType5, 252);
          put(burst, sysinfoType5, 282);
          put(burst, Q3.slice(0, 10), 500);
        } else {
          const bkn1 = randBits(r, 216);
          const bkn2 = randBits(r, 216);
          // A per-slot ACCESS-ASSIGN, else the worked one.
          const own = aachFor?.({ mn, fn, tn }) ?? null;
          const aach = own === null ? aachType5 : Uint8Array.from(rmEncodeLocal([...own]).map((v, i) => v ^ aachP[i]));
          put(burst, bkn1, 14);
          put(burst, aach.slice(0, 14), 230);
          put(burst, N, 244);
          put(burst, aach.slice(14), 266);
          put(burst, bkn2, 282);
          put(burst, Q3.slice(0, 10), 500);
        }
        // FN18 + MCCH (TN1, FN1–17) stay live; traffic slots blank.
        const live = fn === 18 || (tn === 1 && fn <= 17);
        const bb = isSB ? burst.slice(252, 282) : Uint8Array.from([...burst.slice(230, 244), ...burst.slice(266, 282)]);
        slots.push({
          kind: isSB ? 'SB' : 'NDB', tn, fn, mn,
          bits: burst,
          expect: {
            burst: isSB ? 'SB' : 'NDB', tn, fn, mn,
            bb,
            bkn1: live || isSB ? burst.slice(isSB ? 94 : 14, isSB ? 214 : 230) : new Uint8Array(216),
            bkn2: live || isSB ? burst.slice(282, 498) : new Uint8Array(216),
            sb: isSB ? burst.slice(94, 214) : null,
          },
        });
      }
    }
  }
  return { slots, mcc, mnc, colour, sysinfoInfo };
}
/** Slots → complex baseband at `fs` through the SRRC, offset, noise. */
function modulate(plan, { fs = 72000, snrDb = Infinity, offsetHz = 0, seed = 1 } = {}) {
  const sps = fs / 18000;
  const dibits = [];
  for (const s of plan.slots) for (let i = 0; i < 510; i += 2) dibits.push(`${s.bits[i]}${s.bits[i + 1]}`);
  const syms = dibits.length;
  const span = 8;
  const N = Math.ceil(syms * sps);
  const norm = (() => {
    let e = 0;
    for (let n = -Math.ceil(span * sps); n <= Math.ceil(span * sps); n++) e += srrcT(n / sps) ** 2;
    // Σ g² over 1/sps steps ≈ sps·∫srrc² = sps: unit average power needs the sps factor.
    return Math.sqrt(sps / e);
  })();
  const I = new Float32Array(N);
  const Q = new Float32Array(N);
  // Phase path, then pulse shaping.
  let acc = 0;
  const cPath = new Float32Array(syms + 1);
  const sPath = new Float32Array(syms + 1);
  cPath[0] = 1; sPath[0] = 0;
  for (let k = 0; k < syms; k++) {
    acc += DPHI[dibits[k]];
    cPath[k + 1] = Math.cos(acc);
    sPath[k + 1] = Math.sin(acc);
  }
  for (let n = 0; n < N; n++) {
    const t = n / sps;
    let re = 0;
    let im = 0;
    for (let k = Math.max(0, Math.floor(t) - span); k <= Math.min(syms - 1, Math.ceil(t) + span); k++) {
      const g = srrcT(t - k) * norm;
      re += g * cPath[k + 1];
      im += g * sPath[k + 1];
    }
    const off = (2 * Math.PI * offsetHz * n) / fs;
    I[n] = re * Math.cos(off) - im * Math.sin(off);
    Q[n] = re * Math.sin(off) + im * Math.cos(off);
  }
  if (Number.isFinite(snrDb)) {
    const r = rng(seed);
    const sigma = Math.sqrt((10 ** (-snrDb / 10) * fs) / 25000 / 2);
    const nI = new Float32Array(N);
    const nQ = new Float32Array(N);
    for (let n = 0; n < N; n++) {
      nI[n] = sigma * Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());
      nQ[n] = sigma * Math.sqrt(-2 * Math.log(1 - r())) * Math.sin(2 * Math.PI * r());
    }
    // Band-limit to ±12.5 kHz (windowed sinc, unit DC gain), the 25 kHz CA,
    // then rescale to exactly the stated in-band SNR (unit signal power).
    const L = 81;
    const raw = Array.from({ length: L }, (_, i) => {
      const mm = i - (L - 1) / 2;
      const w = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (L - 1));
      return (mm === 0 ? (2 * 12500) / fs : Math.sin((2 * Math.PI * 12500 * mm) / fs) / (Math.PI * mm)) * w;
    });
    const dc = raw.reduce((a, b) => a + b, 0);
    const h = raw.map(v => v / dc);
    let p = 0;
    const fI = new Float32Array(N);
    const fQ = new Float32Array(N);
    for (let n = 0; n < N; n++) {
      let a = 0; let b = 0;
      for (let j = 0; j < L; j++) {
        const idx = n + j - ((L - 1) / 2);
        if (idx >= 0 && idx < N) { a += h[j] * nI[idx]; b += h[j] * nQ[idx]; }
      }
      fI[n] = a; fQ[n] = b;
      p += a * a + b * b;
    }
    const want = 10 ** (-snrDb / 10);
    const g = Math.sqrt(want / (p / N));
    for (let n = 0; n < N; n++) {
      I[n] += g * fI[n]; Q[n] += g * fQ[n];
    }
  }
  return { I, Q, fs, slotSymbols: syms };
}
/** Feed a signal to a decoder in blocks; collect the PHY's bursts. */
function run(sig, { block = 4096 } = {}) {
  const bursts = [];
  const d = createDecoder({ rateHz: sig.fs, now: () => 0, onBurst: b => bursts.push(structuredCloneable(b)) });
  for (let at = 0; at < sig.I.length; at += block) {
    d.process({ I: sig.I.subarray(at, at + block), Q: sig.Q.subarray(at, at + block) }, sig.fs, (at / sig.fs) * 1000);
  }
  return { d, bursts };
}
// The burst carries typed arrays; freeze a plain copy for stable comparison.
function structuredCloneable(b) {
  return {
    ...b,
    bb: [...b.bb], bkn1: [...b.bkn1], bkn2: [...b.bkn2], sb: b.sb ? [...b.sb] : null,
    soft: b.soft ? { bkn1: [...b.soft.bkn1], bkn2: [...b.soft.bkn2], sb: b.soft.sb ? [...b.soft.sb] : null } : null,
  };
}
function score(plan, bursts, { skipMultiframes = 1, skipLast = 0, bits = true } = {}) {
  let good = 0;
  let total = 0;
  const list = plan.slots.slice(skipMultiframes * 72, plan.slots.length - skipLast);
  for (const e of list) {
    const ms = (plan.slots.indexOf(e) * 255 * 1000) / 18000;
    const b = bursts.find(x => !x.missed && Math.abs(x.atMs - ms) <= 2.5);
    total++;
    if (!b) continue;
    const eq = (a, c) => a.length === c.length && a.every((v, i) => v === c[i]);
    const fields = b.burst === e.expect.burst && b.tn === e.tn && b.fn === e.fn && b.mn === e.mn
      && b.training === (e.kind === 'NDB' ? 1 : null);
    const exact = eq(b.bb, [...e.expect.bb]) && eq(b.bkn1, [...e.expect.bkn1])
      && eq(b.bkn2, [...e.expect.bkn2]) && (e.expect.sb === null ? b.sb === null : eq(b.sb, [...e.expect.sb]));
    if (fields && (exact || !bits)) good++;
  }
  return { good, total, ratio: good / total };
}

describe('TETRA PHY (EN 300 392-2)', () => {
  it('a clean 4-multiframe carrier: lock, every SB/NDB, exact bits and counters', () => {
    const plan = buildPlan({ multiframes: 4 });
    const { d, bursts } = run(modulate(plan, {}));
    const s = score(plan, bursts, { skipMultiframes: 2, skipLast: 1 });
    expect(s).toMatchObject({ total: 143 });
    expect(s.ratio).toBe(1);
    expect(d.stats().locks).toBeGreaterThanOrEqual(1);
    expect(d.stats().drops).toBe(0);
    // The shape on every burst: training flag, error counts, soft.
    const live = bursts.filter(b => !b.missed);
    expect(live.length).toBeGreaterThan(70);
    for (const b of live) {
      expect(Object.keys(b).sort()).toEqual(
        ['atMs', 'bb', 'bkn1', 'bkn2', 'burst', 'errors', 'fn', 'mn', 'missed', 'sb', 'slot', 'soft', 'sync', 'sysinfo', 'tn', 'training'].sort(),
      );
      if (b.burst === 'SB') {
        expect(b.training).toBe(null);
        expect(b.errors.sync).toBeLessThanOrEqual(5);
      } else {
        expect(b.training).toBe(1);
        expect(b.errors.centre).toBeLessThanOrEqual(5);
      }
    }
    // The FN18 SB sits at TN = 4 − (MN + 1) mod 4; FN rolls 18 → 1.
    const sbs = live.filter(b => b.burst === 'SB' && b.fn !== null);
    expect(sbs.length).toBe(2); // MN3 + MN4 (lock + seed ride MN1–MN2)
    for (const sb of sbs) {
      expect(sb.fn).toBe(18);
      expect(sb.tn).toBe(bschTn(sb.mn));
    }
    // The first burst comes only after lock: nothing from acquisition.
    expect(bursts[0].atMs).toBeGreaterThan(500);
  }, 120_000);

  it('repeater-style impairments: ±2 kHz at 12 dB locks, holds and decodes', () => {
    for (const [name, opts] of [
      // The original noise seed 3 is back. It had been moved
      // to 5, which hid a ~15 % lock failure: one missed SB in four
      // multiframes lost the lock (the clock refused pairs across a miss)
      // and ±π/8 acquisition missed ~1 SB in 12 at 12 dB. The lock-rate
      // test below measures the margin over many seeds.
      ['+2 kHz', { snrDb: 12, offsetHz: 2000, seed: 3 }],
      ['−2 kHz', { snrDb: 12, offsetHz: -2000, seed: 4 }],
    ]) {
      const plan = buildPlan({ multiframes: 4, seed: 11 });
      const { d, bursts } = run(modulate(plan, opts));
      // Classification and counters, not raw bits: at 12 dB differential
      // noise flips raw bits (modulation theory), while the FCS/RM-verified
      // decodes below prove what the receiver delivers.
      expect(score(plan, bursts, { skipMultiframes: 2, skipLast: 1, bits: false }).ratio, name).toBeGreaterThanOrEqual(0.95);
      expect(d.stats().drops, name).toBe(0);
      const st = d.stats();
      expect(st.locks, name).toBeGreaterThanOrEqual(1);
      expect(st.bschOk, name).toBeGreaterThanOrEqual(2);
      expect(st.sysinfoOk, name).toBeGreaterThanOrEqual(2);
      expect(st.aachOk, name).toBeGreaterThan(50);
    }
  }, 180_000);

  it('lock rate at 12 dB: the first SB pair locks over 2 offsets × 2 plans × 6 noise seeds', () => {
    // Before the fix 59 of 72 such runs (4 offsets)
    // locked on the first SB pair; after it 72 of 72. The threshold allows
    // one late lock in 24 (honest margin, not the measured best).
    let early = 0;
    let total = 0;
    for (const offsetHz of [2000, -2000]) {
      for (const planSeed of [11, 13]) {
        const plan = buildPlan({ multiframes: 3, seed: planSeed });
        for (let seed = 1; seed <= 6; seed++) {
          const { d, bursts } = run(modulate(plan, { snrDb: 12, offsetHz, seed }));
          total++;
          // The first SB pair is MN1 + MN2: lock on MN2's SB (≈ 2.0 s) at the latest.
          if (d.stats().locks >= 1 && bursts.length > 0 && bursts[0].atMs < 2100) early++;
        }
      }
    }
    expect(total).toBe(24);
    expect(early).toBeGreaterThanOrEqual(23);
  }, 300_000);

  it('a missed SB between two good ones still locks (pairs across up to 4 multiframes)', () => {
    // Blank MN2's SB entirely (noise-free otherwise): MN1 + MN3 must pair.
    const plan = buildPlan({ multiframes: 4, seed: 11 });
    const mn2Sb = plan.slots.find(s => s.mn === 2 && s.kind === 'SB');
    for (let i = 214; i < 252; i++) mn2Sb.bits[i] ^= 1;
    const { d, bursts } = run(modulate(plan, {}));
    expect(d.stats().locks).toBe(1);
    // Lock on MN3's SB (≈ 3.0 s), not MN4's (≈ 4.1 s).
    expect(bursts[0].atMs).toBeLessThan(3100);
    expect(d.stats().bschOk).toBeGreaterThanOrEqual(2);
  }, 120_000);

  it('repeater-style offset at 20 dB: ±2 kHz, ≥ 99 % bit-exact', () => {
    for (const [name, opts] of [
      ['+2 kHz', { snrDb: 20, offsetHz: 2000, seed: 5 }],
      ['−2 kHz', { snrDb: 20, offsetHz: -2000, seed: 6 }],
    ]) {
      const plan = buildPlan({ multiframes: 4, seed: 12 });
      const { d, bursts } = run(modulate(plan, opts));
      expect(score(plan, bursts, { skipMultiframes: 2, skipLast: 1 }).ratio, name).toBeGreaterThanOrEqual(0.99);
      expect(d.stats().drops, name).toBe(0);
    }
  }, 180_000);

  it('traffic slots carry zeros; flipping every blanked bit changes nothing', () => {
    const plan = buildPlan({ multiframes: 3, seed: 21 });
    const sig = modulate(plan, {});
    const { d, bursts } = run(sig);
    const key = b => JSON.stringify({
      burst: b.burst, tn: b.tn, fn: b.fn, mn: b.mn, training: b.training,
      bb: b.bb, bkn1: b.bkn1, bkn2: b.bkn2, sb: b.sb,
      sync: b.sync ? [b.sync.tn, b.sync.fn, b.sync.mn] : null,
      sysinfo: b.sysinfo ? [b.sysinfo.mleSysinfo.la, b.sysinfo.carrier.main] : null,
    });
    // Every non-live NDB block is zeroed by position (EN 300 392-2).
    let blanked = 0;
    for (const b of bursts) {
      if (b.missed || b.burst !== 'NDB') continue;
      const live = b.fn === 18 || (b.tn === 1 && b.fn >= 1 && b.fn <= 17);
      if (!live) {
        blanked++;
        expect(b.bkn1.every(v => v === 0)).toBe(true);
        expect(b.bkn2.every(v => v === 0)).toBe(true);
        expect(b.sb).toBe(null);
      }
    }
    expect(blanked).toBeGreaterThan(40);
    // Flip every blanked bit on air: identical bursts, stats and rows.
    const plan2 = buildPlan({ multiframes: 3, seed: 21 });
    for (const s of plan2.slots) {
      const live = s.fn === 18 || (s.tn === 1 && s.fn <= 17);
      if (!live && s.kind === 'NDB') {
        for (let i = 14; i < 230; i++) s.bits[i] ^= 1;
        for (let i = 282; i < 498; i++) s.bits[i] ^= 1;
      }
    }
    const r2 = run(modulate(plan2, {}));
    expect(r2.bursts.map(key)).toEqual(bursts.map(key));
    expect([r2.d.stats(), r2.d.snapshot()]).toEqual([d.stats(), d.snapshot()]);
  }, 180_000);

  it('0 bursts on 10 s of noise', () => {
    const fs = 72000;
    const n = fs * 10;
    const r = rng(99);
    const d = createDecoder({ rateHz: fs, now: () => 0 });
    const B = 7200;
    const I = new Float32Array(B);
    const Q = new Float32Array(B);
    for (let at = 0; at < n; at += B) {
      for (let i = 0; i < B; i++) {
        I[i] = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()) * 0.1;
        Q[i] = Math.sqrt(-2 * Math.log(1 - r())) * Math.sin(2 * Math.PI * r()) * 0.1;
      }
      d.process({ I, Q }, fs, (at / fs) * 1000);
    }
    const st = d.stats();
    expect(st.bursts).toBe(0);
    expect(st.locks).toBe(0);
  }, 120_000);
});

// The PHY's sample and symbol history grew without
// bound while unlocked (~1.9 MB/s on noise). Ten minutes of noise must keep
// every retained buffer under a fixed bound, the same at 5 and at 10 min.
describe('bounded PHY history', () => {
  it('the ring-buffer matched filter equals direct convolution over any block split', () => {
    const taps = srrcTaps(4);
    const r = rng(77);
    const n = 3000;
    const I = Float32Array.from({ length: n }, () => r() - 0.5);
    const Q = Float32Array.from({ length: n }, () => r() - 0.5);
    const f = createIqFilter(taps);
    const outI = [];
    const outQ = [];
    // Uneven blocks, some shorter than the filter, one empty.
    for (const [a, b] of [[0, 5], [5, 5], [5, 40], [40, 1000], [1000, 1013], [1013, n]]) {
      const o = f.process(I.subarray(a, b), Q.subarray(a, b));
      outI.push(...o.I);
      outQ.push(...o.Q);
    }
    expect(outI).toHaveLength(n);
    for (let k = 0; k < n; k++) {
      let a = 0;
      let b = 0;
      for (let j = 0; j < taps.length && j <= k; j++) {
        a += taps[j] * I[k - j];
        b += taps[j] * Q[k - j];
      }
      expect(Math.abs(outI[k] - a)).toBeLessThan(1e-6);
      expect(Math.abs(outQ[k] - b)).toBeLessThan(1e-6);
    }
    f.reset();
    const again = f.process(I.subarray(0, 10), Q.subarray(0, 10));
    expect(again.I[0]).toBeCloseTo(taps[0] * I[0], 6);
  });

  it('symbolMask: per bin, exactly the ideal whose decision region holds the symbol', () => {
    const r = rng(5);
    const rots = ACQ_BINS.map(hz => (2 * Math.PI * hz) / 18_000);
    const ideals = [0.25, 0.75, -0.75, -0.25].map(v => v * Math.PI);
    let checked = 0;
    for (let n = 0; n < 20_000; n++) {
      const d = (r() * 2 - 1) * Math.PI;
      const m = symbolMask(d);
      rots.forEach((rot, ri) => ideals.forEach((ideal, q) => {
        const dist = Math.abs(wrapPi(d - rot - ideal));
        if (Math.abs(dist - ACQ_SYMBOL_TOL) < 1e-9) return;
        checked++;
        expect(((m >> (4 * ri + q)) & 1) === 1, `d=${d} rot=${ri} q=${q}`).toBe(dist <= ACQ_SYMBOL_TOL);
      }));
      // Decision regions partition the circle: one ideal per bin.
      for (let ri = 0; ri < rots.length; ri++) {
        const nib = (m >> (4 * ri)) & 0xf;
        expect(nib !== 0 && (nib & (nib - 1)) === 0).toBe(true);
      }
    }
    expect(ACQ_SYMBOL_TOL).toBe(Math.PI / 4);
    expect(checked).toBeGreaterThan(390_000);
    // A NaN symbol (the stream's first) is never an error.
    expect(symbolMask(NaN)).toBe((1 << (4 * rots.length)) - 1);
  });

  it('searchMasks finds what a full decision-region scan finds (≤ the error cap)', () => {
    const hardErrors = (d, from, rot) => IDEALS_Y.reduce((e, v, i) => e + (Math.abs(wrapPi(d[from + i] - rot - v)) > ACQ_SYMBOL_TOL ? 1 : 0), 0);
    const rots = ACQ_BINS.map(hz => (2 * Math.PI * hz) / 18_000);
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      const d = Array.from({ length: 400 }, () => (r() * 2 - 1) * Math.PI);
      // Plant a y word with a bin rotation and a few symbol errors.
      const at = 20 + Math.floor(r() * 300);
      const rot = rots[Math.floor(r() * rots.length)];
      IDEALS_Y.forEach((v, i) => { d[at + i] = wrapPi(v + rot + (r() - 0.5) * 0.2); });
      const flips = Math.floor(r() * 4);
      for (let f = 0; f < flips; f++) d[at + Math.floor(r() * IDEALS_Y.length)] = (r() * 2 - 1) * Math.PI;
      const base = 1000;
      let best = null;
      for (let i = 0; i + IDEALS_Y.length <= d.length; i++) {
        for (const ro of rots) {
          const e = hardErrors(d, i, ro);
          if (e <= ACQ_MAX_ERRORS && (best === null || e < best.errors)) best = { pos: i + base, errors: e, rot: ro };
        }
      }
      const got = searchMasks(d.map(symbolMask), base, base, base + d.length, ACQ_MAX_ERRORS);
      expect(got, `seed ${seed}`).toEqual(best);
    }
  });

  it('10 min of noise keeps the internal buffers bounded', () => {
    const fs = 72000;
    const r = rng(1234);
    const B = 7200;
    // One second of noise, replayed: the cost is the decoder's, not the RNG's.
    const I0 = new Float32Array(fs);
    const Q0 = new Float32Array(fs);
    for (let i = 0; i < fs; i++) {
      I0[i] = Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r()) * 0.1;
      Q0[i] = Math.sqrt(-2 * Math.log(1 - r())) * Math.sin(2 * Math.PI * r()) * 0.1;
    }
    const d = createDecoder({ rateHz: fs, now: () => 0 });
    // A bound well below one multiframe of history (18 360 symbols): the
    // lock rule keeps SB positions, never the samples between them.
    const SYM_BOUND = 18_360;
    const FILT_BOUND = SYM_BOUND * (fs / 18_000);
    let max = { filt: 0, sym: 0, symD: 0 };
    let atFive = null;
    for (let sec = 0; sec < 600; sec++) {
      for (let at = 0; at < fs; at += B) {
        d.process({ I: I0.subarray(at, at + B), Q: Q0.subarray(at, at + B) }, fs, sec * 1000 + (at / fs) * 1000);
      }
      const b = d.phy.buffers();
      max = { filt: Math.max(max.filt, b.filt), sym: Math.max(max.sym, b.sym), symD: Math.max(max.symD, b.symD) };
      if (sec % 30 === 29) {
        expect(max.sym, `sym at ${sec + 1} s`).toBeLessThanOrEqual(SYM_BOUND);
        expect(max.symD, `symD at ${sec + 1} s`).toBeLessThanOrEqual(SYM_BOUND);
        expect(max.filt, `filt at ${sec + 1} s`).toBeLessThanOrEqual(FILT_BOUND);
      }
      if (sec === 299) atFive = { ...max };
    }
    expect(max).toEqual(atFive);
    expect(d.stats().locks).toBe(0);
  }, 300_000);
});

// Blanking follows the ACCESS-ASSIGN (tables
// 21.82/21.83), not only the slot position. A TN1 slot in frames 1–17 whose
// AACH says traffic (field 1 a UMt) or unallocated (UMx) is blanked exactly
// like a traffic position; a common-control AACH (header 00) keeps it live.
describe('AACH-gated blanking', () => {
  const UMT = [0, 1, 0, 1, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0]; // header 01, field 1 = 010101 (UMt), field 2 access
  const UMX = [1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; // header 11, field 1 = UMx, field 2 = UMx
  const marked = ({ mn, fn, tn }) => tn === 1 && fn >= 1 && fn <= 17 && mn === 3;
  const traffic = ({ mn, fn, tn }) => (marked({ mn, fn, tn }) ? (fn % 2 ? UMT : UMX) : null);
  const key = b => JSON.stringify({ burst: b.burst, tn: b.tn, fn: b.fn, mn: b.mn, bb: b.bb, bkn1: b.bkn1, bkn2: b.bkn2, sb: b.sb });

  it('TN1 slots marked traffic or unallocated by their AACH are zeroed; flipping their blocks changes nothing', () => {
    const plan = buildPlan({ multiframes: 4, seed: 31, aachFor: traffic });
    const { d, bursts } = run(modulate(plan, {}));
    const onMarked = bursts.filter(b => !b.missed && b.burst === 'NDB' && marked(b));
    expect(onMarked.length).toBe(17);
    for (const b of onMarked) {
      expect(b.bkn1.every(v => v === 0), `FN${b.fn}`).toBe(true);
      expect(b.bkn2.every(v => v === 0), `FN${b.fn}`).toBe(true);
    }
    // Positive control: unmarked MCCH slots (MN 4) stay live.
    const live = bursts.filter(b => !b.missed && b.burst === 'NDB' && b.tn === 1 && b.mn === 4 && b.fn <= 17);
    expect(live.length).toBeGreaterThan(10);
    expect(live.some(b => b.bkn1.some(v => v !== 0))).toBe(true);
    // Flip every block bit of the marked slots on air: identical output.
    const plan2 = buildPlan({ multiframes: 4, seed: 31, aachFor: traffic });
    for (const s of plan2.slots) {
      if (s.kind === 'NDB' && marked(s)) {
        for (let i = 14; i < 230; i++) s.bits[i] ^= 1;
        for (let i = 282; i < 498; i++) s.bits[i] ^= 1;
      }
    }
    const r2 = run(modulate(plan2, {}));
    expect(r2.bursts.map(key)).toEqual(bursts.map(key));
    expect([r2.d.stats(), r2.d.snapshot()]).toEqual([d.stats(), d.snapshot()]);
  }, 180_000);
});

describe('cells (EN 300 392-2)', () => {
  it('SYNC field-exact through IQ: TN/FN/MN seed the slot clock', () => {
    const plan = buildPlan({ multiframes: 2, mn0: 4 });
    const { bursts } = run(modulate(plan, {}));
    const sbs = bursts.filter(b => !b.missed && b.burst === 'SB' && b.sync);
    expect(sbs.length).toBeGreaterThanOrEqual(1);
    // The worked values ride every SB (only counters change).
    for (const b of sbs) {
      expect(b.sync).toMatchObject({ systemCode: 0b0011, colourCode: 1 });
      expect(b.sync.mleSync).toMatchObject({ mcc: 0b0010010000, mnc: 1 });
      expect(b.sync.fn).toBe(18);
      expect(b.sync.tn).toBe(bschTn(b.sync.mn));
    }
    // The seed numbers every later slot: advance the SYNC counters by the
    // slot distance, mod (4/18/60) (counters 1-based on air).
    const base = sbs[0];
    const baseIdx = ((base.sync.mn - 1) * 18 + (base.sync.fn - 1)) * 4 + (base.sync.tn - 1);
    const after = bursts.filter(b => !b.missed && b.slot > base.slot && b.fn !== null);
    expect(after.length).toBeGreaterThan(0);
    for (const b of after) {
      const idx = baseIdx + Math.round((b.slot - base.slot) / 255);
      const mn = (Math.floor(idx / 72) % 60) + 1;
      const fn = Math.floor((idx % 72) / 4) + 1;
      const tn = (idx % 4) + 1;
      expect([b.tn, b.fn, b.mn]).toEqual([tn, fn, mn]);
    }
  }, 120_000);

  it('SYSINFO field-exact through IQ: LA, carrier elements, encClass', () => {
    const sysinfo = sysinfoFor({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0, la: 0x1a2b, subClass: 0x55aa, enc: true });
    const plan = buildPlan({ multiframes: 2, sysinfo });
    const { d, bursts } = run(modulate(plan, {}));
    const got = bursts.filter(b => b.sysinfo);
    expect(got.length).toBeGreaterThanOrEqual(1);
    expect(got[0].sysinfo).toMatchObject({
      broadcastType: 0,
      carrier: { main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0 },
      mleSysinfo: expect.objectContaining({ la: 0x1a2b, subscriberClass: 0x55aa, encAvailable: true }),
    });
    expect(d.stats().sysinfoOk).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('one table row per (MCC, MNC, LA, carrier); encClass follows the SYSINFO', () => {
    const mk = enc => sysinfoFor({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0, la: 0x1a2b, subClass: 0x55aa, enc });
    const plan = buildPlan({ multiframes: 3, sysinfo: mk(false) });
    const { d } = run(modulate(plan, {}));
    const snap = d.snapshot();
    expect(snap.list.rows.length).toBe(1);
    const row = snap.list.rows[0];
    expect(row).toMatchObject({ mcc: 0b0010010000, mnc: 1, la: 0x1a2b, encClass: 'none', encrypted: false });
    expect(row.carrier).toMatchObject({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0 });
    expect(snap.table.columns).toEqual(['mcc', 'mnc', 'la', 'downlink', 'uplink', 'encClass', 'lastAtMs', 'count']);
    // Band 5 carrier 0x123 offset +6.25 kHz, duplex 011 (reserved in band 5).
    expect(snap.table.rows[0]).toMatchObject({
      mcc: 0b0010010000, mnc: 1, la: 0x1a2b, encClass: 'none',
      downlink: 500_000_000 + 0x123 * 25_000 + 6250, uplink: null,
    });
    expect(row.freqHz).toBe(500_000_000 + 0x123 * 25_000 + 6250);
    // Same cell, encrypted service available: one row, encClass follows.
    const plan2 = buildPlan({ multiframes: 3, sysinfo: mk(true) });
    const r2 = run(modulate(plan2, {}));
    expect(r2.d.snapshot().list.rows.length).toBe(1);
    expect(r2.d.snapshot().list.rows[0].encClass).toBe('available');
    // A different LA is a different cell.
    const plan3 = buildPlan({
      multiframes: 3,
      sysinfo: sysinfoFor({ main: 0x123, band: 5, offset: 1, duplex: 3, reverse: 0, la: 0x2b3c, subClass: 0x55aa, enc: false }),
    });
    expect(run(modulate(plan3, {})).d.snapshot().list.rows[0].la).toBe(0x2b3c);
  }, 180_000);

  it('AACH decodes on every post-SYNC burst; encrypted blocks stay flagged-only', () => {
    const plan = buildPlan({ multiframes: 3 });
    const { d } = run(modulate(plan, {}));
    const st = d.stats();
    expect(st.aachOk).toBeGreaterThan(50);
    expect(st.aachBad).toBe(0);
    // Flags only: no MAC, no E1 content, no stored identity.
    expect(st.encrypted).toBe(0);
    for (const row of d.snapshot().list.rows) expect(row.encrypted).toBe(false);
  }, 120_000);
});
