// App code (not a port).
// A DAB+ transmitter for the tests and the fake stick. An independent reading of ETSI
// EN 300 401 V2.1.1 and ETSI TS 102 563 V2.1.1, written without looking at
// any DAB receiver or other transmitter (it imports nothing from
// src/sdr/decoders; src/sdr/dsp/fft.js is the app's own FFT):
//
// - TS 102 563 §5.2 the audio super frame (header_firecode over bytes 2…10,
//   G(x) = x^16+x^14+x^13+x^12+x^11+x^5+x^3+x^2+x+1, registers at 0; rfa,
//   dac_rate, sbr_flag, aac_channel_mode, ps_flag, mpeg_surround_config;
//   au_start[1…], alignment; each AU followed by a CRC-16 x^16+x^12+x^5+1,
//   registers at 1, complemented), §6 RS(120, 110) shortened from
//   RS(255, 245) over GF(2^8), P(x) = x^8+x^4+x^3+x^2+1, α = 2,
//   G(x) = Π_{i=0…9}(x + α^i), the virtual interleaver C[i][j] = A[i + j·s];
// - EN 300 401 §5.2.1 the FIB (30 bytes, end marker 0xFF, zero padding,
//   CRC-16 as above), §5.2.2 FIG headers, §6.4.1 FIG 0/0, §6.2.1 FIG 0/1
//   (long form, EEP option 000), §6.3.1 FIG 0/2, §5.2.2.2 / §8.1.13 /
//   §8.1.14.1 FIG 1/0 and 1/1;
// - §10 energy dispersal: PRBS x^9 + x^5 + 1, registers all ones, Table 12;
//   the FIC per 768-bit vector of three FIBs, the MSC per logical frame;
// - §11.1 the mother code (133, 171, 145, 133 octal), §11.1.2 Table 13
//   puncturing vectors and V_T for the tail; §11.2.1 the FIC (21 × PI 16,
//   3 × PI 15); §11.3.2 Table 18 EEP set A;
// - §12 Table 21 time interleaving (16 CIFs; not for the FIC);
// - §13 the CIF (864 CUs of 64 bits, unused CUs = the PRBS), §14.4 block
//   partitioning (FIC: symbols 2…4, MSC: 5…76), §14.5 QPSK
//   q = ((1 − 2p_n) + j(1 − 2p_{n+K}))/√2, §14.6.1 frequency interleaving
//   Π(i) = 13Π(i−1) + 511 mod 2048, §14.7 differential modulation,
//   §14.3 the null symbol and the phase reference symbol (Tables 23, 24),
//   §14.2 Table 22 mode I timing: Tu 2048, Δ 504, Ts 2552, null 2656,
//   76 symbols, 196 608 samples (96 ms) at 2.048 MS/s.
import { FFT } from '@/sdr/dsp/fft.js';
import { silentFrame, toneFrameLc } from './aac960.js';

export const RATE_HZ = 2_048_000;
export const TU = 2048;
export const GUARD = 504;
export const TS = TU + GUARD;
export const TNULL = 2656;
export const SYMBOLS = 76; // l = 1 (PRS) … 76, the null symbol not counted
export const K = 1536;
export const FRAME_SAMPLES = TNULL + SYMBOLS * TS; // 196 608
export const CIF_BITS = 55_296;
export const CU_BITS = 64;
export const CUS = 864;

// ---- bits and bytes ---------------------------------------------------------

/** MSB-first bits of a byte array. */
export function bytesToBits(bytes) {
  const bits = new Uint8Array(bytes.length * 8);
  for (let i = 0; i < bits.length; i++) bits[i] = (bytes[i >> 3] >> (7 - (i & 7))) & 1;
  return bits;
}

function bitWriter() {
  const bits = [];
  return {
    put(value, width) {
      for (let i = width - 1; i >= 0; i--) bits.push(Math.floor(value / 2 ** i) & 1);
    },
    bytes() {
      const out = new Uint8Array(Math.ceil(bits.length / 8));
      for (let i = 0; i < bits.length; i++) if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
      return out;
    },
    get length() { return bits.length; },
  };
}

/** CRC-16 x^16 + x^12 + x^5 + 1, registers at 1, complemented (EN 300 401 Annex E). */
export function crc16(bytes, from = 0, to = bytes.length) {
  let reg = 0xffff;
  for (let i = from; i < to; i++) {
    for (let b = 7; b >= 0; b--) {
      const bit = ((bytes[i] >> b) & 1) ^ (reg >> 15);
      reg = (reg << 1) & 0xffff;
      if (bit) reg ^= 0x1021;
    }
  }
  return ~reg & 0xffff;
}

/** The super frame header's Fire code (TS 102 563 §5.2): over `bytes`, registers at 0, not complemented. */
export function fireCode(bytes) {
  const poly = 0x782f; // x^14 x^13 x^12 x^11 x^5 x^3 x^2 x 1 (x^16 implied)
  let reg = 0;
  for (const byte of bytes) {
    for (let b = 7; b >= 0; b--) {
      const bit = ((byte >> b) & 1) ^ (reg >> 15);
      reg = (reg << 1) & 0xffff;
      if (bit) reg ^= poly;
    }
  }
  return reg;
}

/** The first `n` bits of the energy dispersal PRBS (§10.1). */
export function prbs(n) {
  const out = new Uint8Array(n);
  let reg = 0x1ff; // stages 1 … 9 all ones; bit 0 = stage 1
  for (let i = 0; i < n; i++) {
    const bit = ((reg >> 8) ^ (reg >> 4)) & 1; // stages 9 and 5
    out[i] = bit;
    reg = ((reg << 1) | bit) & 0x1ff;
  }
  return out;
}

// ---- Reed–Solomon (TS 102 563 §6) ---------------------------------------------

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
}
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]);

// G(x) = Π_{i=0…9}(x + α^i), coefficients highest degree first (g[0] = 1).
const RS_GEN = (() => {
  let g = [1];
  for (let i = 0; i < 10; i++) {
    const next = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= gfMul(g[j], GF_EXP[i]);
    }
    g = next;
  }
  return g;
})();

/** The 10 parity bytes of a systematic RS(120, 110) word (135 leading zeros of RS(255, 245) change nothing). */
export function rsEncode120(data) {
  if (data.length !== 110) throw new RangeError('RS(120, 110) takes 110 bytes');
  const parity = new Uint8Array(10);
  for (const byte of data) {
    const feedback = byte ^ parity[0];
    for (let j = 0; j < 9; j++) parity[j] = parity[j + 1] ^ gfMul(feedback, RS_GEN[j + 1]);
    parity[9] = gfMul(feedback, RS_GEN[10]);
  }
  return parity;
}

/** The value of a byte polynomial (first byte = highest degree) at α^power: 0 for every codeword at powers 0 … 9. */
export function rsSyndrome(word, power) {
  let acc = 0;
  for (const byte of word) acc = gfMul(acc, GF_EXP[power % 255]) ^ byte;
  return acc;
}

/** The transmitted 120·s bytes of a 110·s-byte super frame (§6.2 – 6.5). */
export function rsProtect(frame, s) {
  if (frame.length !== 110 * s) throw new RangeError('super frame size is 110 · s');
  const out = new Uint8Array(120 * s);
  out.set(frame);
  const row = new Uint8Array(110);
  for (let i = 0; i < s; i++) {
    for (let j = 0; j < 110; j++) row[j] = frame[i + j * s];
    const p = rsEncode120(row);
    for (let r = 0; r < 10; r++) out[110 * s + i + r * s] = p[r];
  }
  return out;
}

// ---- the audio super frame (TS 102 563 §5.2) -----------------------------------

const AUS = { '0,1': 2, '1,1': 3, '0,0': 4, '1,0': 6 };
const FIRST_AU = { 2: 5, 3: 6, 4: 8, 6: 11 };

/**
 * One audio super frame of 110·s bytes: the header (firecode, audio
 * parameters, au_start[1…], alignment) and num_aus AUs each followed by its
 * CRC. `auOf(n, bytes)` gives AU n of this frame at exactly `bytes` bytes;
 * the room is shared out evenly, the first AUs one byte longer.
 * Returns { bytes, aus }.
 */
export function superframe({ s, dacRate = 48_000, sbr = false, ps = false, stereo = false, auOf }) {
  const dac = dacRate === 48_000 ? 1 : dacRate === 32_000 ? 0 : null;
  if (dac === null) throw new RangeError('dacRate is 32 000 or 48 000');
  const numAus = AUS[`${dac},${sbr ? 1 : 0}`];
  const size = 110 * s;
  const first = FIRST_AU[numAus];
  const room = size - first - 2 * numAus;
  const base = Math.floor(room / numAus);
  const sizes = Array.from({ length: numAus }, (_, n) => base + (n < room - base * numAus ? 1 : 0));
  const starts = [first];
  for (let n = 1; n < numAus; n++) starts.push(starts[n - 1] + sizes[n - 1] + 2);

  const out = new Uint8Array(size);
  const w = bitWriter();
  w.put(0, 16); // firecode, set below
  w.put(0, 1); // rfa
  w.put(dac, 1);
  w.put(sbr ? 1 : 0, 1);
  w.put(stereo ? 1 : 0, 1);
  w.put(ps ? 1 : 0, 1);
  w.put(0, 3); // mpeg_surround_config
  for (let n = 1; n < numAus; n++) w.put(starts[n], 12);
  if (!(dac === 1 && sbr)) w.put(0, 4);
  const head = w.bytes();
  if (head.length !== first) throw new Error('header length');
  out.set(head);
  const aus = [];
  for (let n = 0; n < numAus; n++) {
    const au = auOf(n, sizes[n]);
    if (au.length !== sizes[n]) throw new RangeError(`AU ${n} is ${au.length} bytes, its slot ${sizes[n]}`);
    out.set(au, starts[n]);
    const crc = crc16(au);
    out[starts[n] + sizes[n]] = crc >> 8;
    out[starts[n] + sizes[n] + 1] = crc & 0xff;
    aus.push(au);
  }
  const fire = fireCode(out.subarray(2, 11));
  out[0] = fire >> 8;
  out[1] = fire & 0xff;
  return { bytes: out, aus, numAus };
}

// ---- FIBs and FIGs (EN 300 401 §5.2, §6, §8) -----------------------------------

const PROTECTION = { '1-A': 0, '2-A': 1, '3-A': 2, '4-A': 3 };
const CUS_PER_N = { '1-A': 12, '2-A': 8, '3-A': 6, '4-A': 4 };

function figHeader(type, length) {
  if (length < 1 || length > 29) throw new RangeError('FIG data field is 1 … 29 bytes');
  return (type << 5) | length;
}

export const figs = {
  /** FIG 0/0: EId, no change, alarm off, the CIF count. */
  ensemble(eid, cifCount) {
    const c = ((cifCount % 5000) + 5000) % 5000;
    const high = Math.floor(c / 250);
    const low = c % 250;
    return Uint8Array.of(figHeader(0, 5), 0x00, eid >> 8, eid & 0xff, (high & 0x1f), low);
  },
  /** FIG 0/1, long form, option 000 (EEP set A), one field per sub-channel. */
  subchannels(list) {
    const w = bitWriter();
    for (const sc of list) {
      w.put(sc.subchannel, 6);
      w.put(sc.startCu, 10);
      w.put(1, 1); // long form
      w.put(0, 3); // option 000
      w.put(PROTECTION[sc.protection], 2);
      w.put(sc.sizeCu, 10);
    }
    const body = w.bytes();
    return Uint8Array.of(figHeader(0, body.length + 1), 0x01, ...body);
  },
  /** FIG 0/2, 16-bit SIds, one DAB+ audio component each (ASCTy 63, primary). */
  services(list) {
    const w = bitWriter();
    for (const sv of list) {
      w.put(sv.sid, 16);
      w.put(0, 1); // Rfa
      w.put(sv.ca ? 1 : 0, 3); // CAId
      w.put(1, 4); // number of components
      w.put(0, 2); // TMId 00: stream audio
      w.put(63, 6); // ASCTy: DAB+
      w.put(sv.subchannel, 6);
      w.put(1, 1); // primary
      w.put(sv.ca ? 1 : 0, 1); // CA flag
    }
    const body = w.bytes();
    return Uint8Array.of(figHeader(0, body.length + 1), 0x02, ...body);
  },
  /** FIG 1/0 or 1/1: charset 0, the identifier, 16 characters, the short-label flags. */
  label(extension, id, text, short) {
    const chars = new Uint8Array(16);
    const t = String(text).slice(0, 16);
    for (let i = 0; i < t.length; i++) chars[i] = t.charCodeAt(i) & 0xff;
    let flags = 0;
    // The abbreviated label: each character of `short` taken in order from the label (≤ 8).
    let at = 0;
    for (const ch of String(short ?? t.slice(0, 8)).slice(0, 8)) {
      const found = t.indexOf(ch, at);
      if (found < 0) break;
      flags |= 0x8000 >> found;
      at = found + 1;
    }
    return Uint8Array.of(figHeader(1, 21), extension & 7, id >> 8, id & 0xff, ...chars, flags >> 8, flags & 0xff);
  },
};

/** One FIB: the FIGs, the end marker and zero padding if they do not fill 30 bytes, then the CRC. */
export function fib(list) {
  const out = new Uint8Array(32);
  let at = 0;
  for (const f of list) {
    if (at + f.length > 30) throw new RangeError('FIGs exceed 30 bytes');
    out.set(f, at);
    at += f.length;
  }
  if (at < 30) out[at] = 0xff;
  const crc = crc16(out, 0, 30);
  out[30] = crc >> 8;
  out[31] = crc & 0xff;
  return out;
}

// ---- convolutional coding and puncturing (§11) --------------------------------

const PI_VECTORS = [
  null,
  '11001000100010001000100010001000', '11001000100010001100100010001000', '11001000110010001100100010001000',
  '11001000110010001100100011001000', '11001100110010001100100011001000', '11001100110010001100110011001000',
  '11001100110011001100110011001000', '11001100110011001100110011001100', '11101100110011001100110011001100',
  '11101100110011001110110011001100', '11101100111011001110110011001100', '11101100111011001110110011101100',
  '11101110111011001110110011101100', '11101110111011001110111011101100', '11101110111011101110111011101100',
  '11101110111011101110111011101110', '11111110111011101110111011101110', '11111110111011101111111011101110',
  '11111110111111101111111011101110', '11111110111111101111111011111110', '11111111111111101111111011111110',
  '11111111111111101111111111111110', '11111111111111111111111111111110', '11111111111111111111111111111111',
].map(s => (s ? Uint8Array.from(s, c => Number(c)) : null));
const VT = Uint8Array.from('110011001100110011001100', c => Number(c));

/**
 * The mother code (K = 7, rate 1/4) of `bits`, then puncturing (§11.1.2):
 * `profile` lists [blocks, PI] in order (each block 128 mother bits = 32
 * input bits); the 24 tail bits use V_T. Returns the punctured codeword.
 */
export function convEncodePunctured(bits, profile) {
  const I = bits.length;
  const blocks = profile.reduce((n, [b]) => n + b, 0);
  if (blocks * 32 !== I) throw new RangeError(`profile covers ${blocks * 32} bits, input ${I}`);
  const mother = new Uint8Array(4 * (I + 6));
  const a = i => (i >= 0 && i < I ? bits[i] : 0);
  for (let i = 0; i < I + 6; i++) {
    const a0 = a(i);
    const a1 = a(i - 1);
    const a2 = a(i - 2);
    const a3 = a(i - 3);
    const a4 = a(i - 4);
    const a5 = a(i - 5);
    const a6 = a(i - 6);
    mother[4 * i] = a0 ^ a2 ^ a3 ^ a5 ^ a6;
    mother[4 * i + 1] = a0 ^ a1 ^ a2 ^ a3 ^ a6;
    mother[4 * i + 2] = a0 ^ a1 ^ a4 ^ a6;
    mother[4 * i + 3] = a0 ^ a2 ^ a3 ^ a5 ^ a6;
  }
  const out = [];
  let at = 0;
  for (const [count, pi] of profile) {
    const v = PI_VECTORS[pi];
    for (let b = 0; b < count; b++) {
      for (let j = 0; j < 128; j++) if (v[j & 31]) out.push(mother[at + j]);
      at += 128;
    }
  }
  for (let j = 0; j < 24; j++) if (VT[j]) out.push(mother[at + j]);
  return Uint8Array.from(out);
}

/** EEP set A (Table 18) for 8n kbit/s: [[L1, PI1], [L2, PI2]]. */
export function eepProfile(protection, n) {
  switch (protection) {
    case '1-A': return [[6 * n - 3, 24], [3, 23]];
    case '2-A': return n === 1 ? [[5, 13], [1, 12]] : [[2 * n - 3, 14], [4 * n + 3, 13]];
    case '3-A': return [[6 * n - 3, 8], [3, 7]];
    case '4-A': return [[4 * n - 3, 3], [2 * n + 3, 2]];
    default: throw new RangeError(`protection ${protection}`);
  }
}

export const FIC_PROFILE = Object.freeze([[21, 16], [3, 15]]);

// §12 Table 21: r' = r − TIME_DELAY[i mod 16].
export const TIME_DELAY = Object.freeze([0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15]);

// ---- OFDM (§14) -----------------------------------------------------------------

/** F(n) = d_n − 1024 (§14.6.1): the carrier of QPSK symbol n. */
export const FREQ_MAP = (() => {
  const map = new Int16Array(K);
  let p = 0;
  let n = 0;
  for (let i = 0; i < 2048; i++) {
    if (i > 0) p = (13 * p + 511) % 2048;
    if (p >= 256 && p <= 1792 && p !== 1024) map[n++] = p - 1024;
  }
  return map;
})();

// Table 23 rows [kMin, k', i, n] (kMax = kMin + 31) and Table 24 h[i][j].
const PRS_ROWS = [
  [-768, 0, 1], [-736, 1, 2], [-704, 2, 0], [-672, 3, 1], [-640, 0, 3], [-608, 1, 2], [-576, 2, 2], [-544, 3, 3],
  [-512, 0, 2], [-480, 1, 1], [-448, 2, 2], [-416, 3, 3], [-384, 0, 1], [-352, 1, 2], [-320, 2, 3], [-288, 3, 3],
  [-256, 0, 2], [-224, 1, 2], [-192, 2, 2], [-160, 3, 1], [-128, 0, 1], [-96, 1, 3], [-64, 2, 1], [-32, 3, 2],
  [1, 0, 3], [33, 3, 1], [65, 2, 1], [97, 1, 1], [129, 0, 2], [161, 3, 2], [193, 2, 1], [225, 1, 0],
  [257, 0, 2], [289, 3, 2], [321, 2, 3], [353, 1, 3], [385, 0, 0], [417, 3, 2], [449, 2, 1], [481, 1, 3],
  [513, 0, 3], [545, 3, 3], [577, 2, 3], [609, 1, 0], [641, 0, 3], [673, 3, 0], [705, 2, 1], [737, 1, 1],
];
const H = [
  '0200001120002211',
  '0323013021232330',
  '0002021322022013',
  '0121033223212132',
].map(row => Uint8Array.from(row + row, c => Number(c)));

/** φ_k of the phase reference symbol (§14.3.2) in quarter turns (0 … 3), for k ≠ 0 in −768 … 768. */
export function prsPhase(k) {
  for (const [kMin, i, n] of PRS_ROWS) {
    if (k >= kMin && k <= kMin + 31) return (H[i][k - kMin] + n) % 4;
  }
  throw new RangeError(`carrier ${k}`);
}

const QUARTER = [[1, 0], [0, 1], [-1, 0], [0, -1]];

// ---- impairments -------------------------------------------------------------

function rngOf(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The signal resampled as by a clock `ppm` fast (windowed sinc, 32 taps). */
function resample(re, im, ppm) {
  const step = 1 + ppm * 1e-6;
  const n = Math.floor((re.length - 32) / step);
  const outRe = new Float32Array(re.length);
  const outIm = new Float32Array(re.length);
  const half = 16;
  for (let m = 0; m < n; m++) {
    const t = m * step;
    const base = Math.floor(t);
    const frac = t - base;
    let sr = 0;
    let si = 0;
    for (let j = -half + 1; j <= half; j++) {
      const idx = base + j;
      if (idx < 0 || idx >= re.length) continue;
      const x = j - frac;
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const win = 0.5 + 0.5 * Math.cos((Math.PI * x) / half);
      const c = sinc * win;
      sr += re[idx] * c;
      si += im[idx] * c;
    }
    outRe[m] = sr;
    outIm[m] = si;
  }
  return [outRe, outIm];
}

// ---- the ensemble -------------------------------------------------------------

function layout(services) {
  let next = 0;
  return services.map(sv => {
    const bitrate = sv.bitrateKbps ?? 48;
    if (bitrate % 8 !== 0) throw new RangeError('EEP set A needs 8n kbit/s');
    const n = bitrate / 8;
    const protection = sv.protection ?? '3-A';
    const sizeCu = CUS_PER_N[protection] * n;
    const startCu = sv.startCu ?? next;
    next = startCu + sizeCu;
    if (next > CUS) throw new RangeError('sub-channels exceed 864 CUs');
    return { ...sv, n, protection, sizeCu, startCu, bitrateKbps: bitrate };
  });
}

/** The 12 FIBs (3 per CIF) of one transmission frame whose first CIF is `cif`. */
function frameFibs(ensemble, services, cif) {
  const items = [
    figs.subchannels(services),
    figs.services(services),
    figs.label(0, ensemble.eid, ensemble.label, ensemble.shortLabel),
    ...services.map(sv => figs.label(1, sv.sid, sv.label, sv.shortLabel)),
  ];
  for (const item of items) if (item.length > 30) throw new RangeError('a FIG longer than a FIB (too many services for one FIG 0/2)');
  const fibs = [];
  let q = 0;
  for (let f = 0; f < 12; f++) {
    const list = f === 0 ? [figs.ensemble(ensemble.eid, cif)] : [];
    let used = list.reduce((s, x) => s + x.length, 0);
    for (;;) {
      const item = items[q % items.length];
      if (used + item.length > 30) break;
      list.push(item);
      used += item.length;
      q++;
      if (list.length > 6) break;
    }
    fibs.push(fib(list));
  }
  return fibs;
}

function encodeFicFrame(fibs) {
  // Four 768-bit vectors (3 FIBs each), dispersed, coded to 2304 bits, joined to 9216 bits.
  const out = new Uint8Array(9216);
  const disperse = prbs(768);
  for (let c = 0; c < 4; c++) {
    const bits = new Uint8Array(768);
    for (let f = 0; f < 3; f++) bits.set(bytesToBits(fibs[3 * c + f]), 256 * f);
    for (let i = 0; i < 768; i++) bits[i] ^= disperse[i];
    const coded = convEncodePunctured(bits, FIC_PROFILE);
    if (coded.length !== 2304) throw new Error('FIC codeword length');
    out.set(coded, 2304 * c);
  }
  return out;
}

/**
 * The DAB+ ensemble as 2.048 MS/s I/Q. Starts with a null symbol at sample 0. The time
 * interleaver is warm: `warmFrames` frames are encoded first and dropped.
 */
export function dabEnsemble({
  ensemble = {}, services = [], frames = 2, snrDb = null, offsetHz = 0, ppm = 0, echo = null, seed = 1, amp = 0.2,
  warmFrames = 4, superframePeriod = 0,
} = {}) {
  const ens = { eid: 0x4001, label: 'ATS TEST', ...ensemble };
  const plan = layout(services);
  const totalFrames = warmFrames + frames;
  const totalCifs = 4 * totalFrames;
  const firstCif = 4 * warmFrames;
  const rand = rngOf(seed);

  // Super frames per service (one per 5 CIFs), and each CIF's logical frame codeword.
  const svOut = plan.map(sv => ({ sid: sv.sid, subchannel: sv.subchannel, startCu: sv.startCu, sizeCu: sv.sizeCu, superframes: [], aus: [] }));
  const codewords = plan.map(() => []);
  const sfCount = Math.ceil(totalCifs / 5);
  plan.forEach((sv, si) => {
    const s = sv.n;
    const disperse = prbs(192 * s);
    const profile = eepProfile(sv.protection, s);
    const numAus = AUS[`${(sv.dacRate ?? 48_000) === 48_000 ? 1 : 0},${sv.sbr ? 1 : 0}`];
    const sfBytes = [];
    for (let k = 0; k < sfCount; k++) {
      const content = superframePeriod > 0 ? k % superframePeriod : k;
      let frame;
      if (sv.ca) {
        // A scrambled service: bytes nobody may decode.
        frame = new Uint8Array(110 * s);
        const r = rngOf(seed * 7919 + sv.sid * 31 + content);
        for (let i = 0; i < frame.length; i++) frame[i] = Math.floor(r() * 256);
        svOut[si].aus.push([]);
      } else {
        const sf = superframe({
          s,
          dacRate: sv.dacRate ?? 48_000,
          sbr: sv.sbr ?? false,
          ps: sv.ps ?? false,
          auOf: (n, bytes) => {
            const global = content * numAus + n; // AU index across super frames
            if (sv.au) return sv.au(global, bytes);
            if (sv.audio === 'tone') {
              if (global % 2 === 1) return silentFrame({ bytes });
              return toneFrameLc({ bytes, sign: global % 4 === 0 ? 1 : -1 });
            }
            return silentFrame({ bytes });
          },
        });
        frame = sf.bytes;
        svOut[si].aus.push(sf.aus);
      }
      svOut[si].superframes.push(frame);
      sfBytes.push(rsProtect(frame, s));
    }
    for (let r = 0; r < totalCifs; r++) {
      const sf = sfBytes[Math.floor(r / 5)];
      const part = r % 5;
      const bits = bytesToBits(sf.subarray(part * 24 * s, (part + 1) * 24 * s));
      for (let i = 0; i < bits.length; i++) bits[i] ^= disperse[i];
      const coded = convEncodePunctured(bits, profile);
      if (coded.length !== sv.sizeCu * CU_BITS) throw new Error(`EEP codeword ${coded.length} ≠ ${sv.sizeCu * CU_BITS}`);
      codewords[si].push(coded);
    }
  });
  // Only the output frames' super frames are reported.
  const firstSf = Math.ceil(firstCif / 5);
  for (const sv of svOut) {
    sv.superframes = sv.superframes.slice(firstSf);
    sv.aus = sv.aus.slice(firstSf);
  }

  // The CIFs: padding PRBS, then each sub-channel's time-interleaved bits.
  const padding = prbs(CIF_BITS);
  const cifOf = r => {
    const cif = padding.slice();
    plan.forEach((sv, si) => {
      const len = sv.sizeCu * CU_BITS;
      const base = sv.startCu * CU_BITS;
      for (let i = 0; i < len; i++) {
        const src = r - TIME_DELAY[i % 16];
        cif[base + i] = src >= 0 ? codewords[si][src][i] : 0;
      }
    });
    return cif;
  };

  // OFDM.
  const fft = FFT.ofLength(TU);
  const binRe = new Float32Array(TU);
  const binIm = new Float32Array(TU);
  const tRe = new Float32Array(TU);
  const tIm = new Float32Array(TU);
  const scale = amp / Math.sqrt(K / (TU * TU)); // the IFFT's RMS for unit carriers is √K / TU
  const outLen = frames * FRAME_SAMPLES;
  let I = new Float32Array(outLen);
  let Q = new Float32Array(outLen);
  const zRe = new Float64Array(TU);
  const zIm = new Float64Array(TU);
  const putSymbol = (at) => {
    binRe.fill(0);
    binIm.fill(0);
    for (let k = -768; k <= 768; k++) {
      if (k === 0) continue;
      const b = (k + TU) % TU;
      binRe[b] = zRe[b];
      binIm[b] = zIm[b];
    }
    fft.inverse(binRe, binIm, tRe, tIm);
    for (let n = 0; n < TS; n++) {
      const src = (n - GUARD + TU) % TU;
      I[at + n] = tRe[src] * scale;
      Q[at + n] = tIm[src] * scale;
    }
  };
  for (let fr = 0; fr < frames; fr++) {
    const frameIndex = warmFrames + fr;
    const cif0 = 4 * frameIndex;
    const ficBits = encodeFicFrame(frameFibs(ens, plan, cif0));
    const msc = new Uint8Array(4 * CIF_BITS);
    for (let c = 0; c < 4; c++) msc.set(cifOf(cif0 + c), c * CIF_BITS);
    let at = fr * FRAME_SAMPLES + TNULL; // the null symbol stays zero
    // l = 1: the PRS.
    zRe.fill(0);
    zIm.fill(0);
    for (let k = -768; k <= 768; k++) {
      if (k === 0) continue;
      const [re, im] = QUARTER[prsPhase(k)];
      const b = (k + TU) % TU;
      zRe[b] = re;
      zIm[b] = im;
    }
    putSymbol(at);
    at += TS;
    for (let l = 2; l <= SYMBOLS; l++) {
      const block = l <= 4 ? ficBits.subarray((l - 2) * 3072, (l - 1) * 3072) : msc.subarray((l - 5) * 3072, (l - 4) * 3072);
      for (let n = 0; n < K; n++) {
        const qRe = (1 - 2 * block[n]) / Math.SQRT2;
        const qIm = (1 - 2 * block[n + K]) / Math.SQRT2;
        const b = (FREQ_MAP[n] + TU) % TU;
        const pr = zRe[b];
        const pi = zIm[b];
        zRe[b] = pr * qRe - pi * qIm;
        zIm[b] = pr * qIm + pi * qRe;
      }
      putSymbol(at);
      at += TS;
    }
  }

  // Impairments: echo, sample clock, frequency offset, noise.
  if (echo) {
    const d = echo.delaySamples;
    const g = 10 ** ((echo.gainDb ?? -6) / 20);
    const eRe = I.slice();
    const eIm = Q.slice();
    for (let n = d; n < outLen; n++) {
      I[n] += g * eRe[n - d];
      Q[n] += g * eIm[n - d];
    }
  }
  if (ppm) [I, Q] = resample(I, Q, ppm);
  if (offsetHz) {
    const w = (2 * Math.PI * offsetHz) / RATE_HZ;
    for (let n = 0; n < outLen; n++) {
      const c = Math.cos(w * n);
      const s = Math.sin(w * n);
      const re = I[n];
      const im = Q[n];
      I[n] = re * c - im * s;
      Q[n] = re * s + im * c;
    }
  }
  if (snrDb !== null && snrDb !== undefined) {
    // Signal power during symbols is amp² (complex). The noise is white over
    // 2.048 MHz; SNR is counted in the 1.536 MHz the carriers occupy.
    const inBand = (amp * amp) / 10 ** (snrDb / 10);
    const total = inBand * (RATE_HZ / 1_536_000);
    const sigma = Math.sqrt(total / 2);
    for (let n = 0; n < outLen; n++) {
      const u1 = 1 - rand();
      const u2 = rand();
      const r = Math.sqrt(-2 * Math.log(u1)) * sigma;
      I[n] += r * Math.cos(2 * Math.PI * u2);
      Q[n] += r * Math.sin(2 * Math.PI * u2);
    }
  }
  return { i: I, q: Q, rateHz: RATE_HZ, frameSamples: FRAME_SAMPLES, frames, firstCif, services: svOut };
}

/**
 * 480 ms (5 frames = 20 CIFs = 4 super frames) that loop seamlessly: 40 CIFs
 * are encoded with super frame contents repeating every 4, the last 20 kept,
 * so the time interleaver's state at the end leads into the start. The CIF
 * count in FIG 0/0 jumps back by 20 at the wrap.
 */
export function dabLoop(options = {}) {
  const { frames, ...rest } = options;
  void frames;
  return dabEnsemble({ ...rest, frames: 5, warmFrames: 5, superframePeriod: 4 });
}
