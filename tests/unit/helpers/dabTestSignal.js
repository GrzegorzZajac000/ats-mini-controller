// App code (not a port).
// A DAB transmission mode I test transmitter for the OFDM tests: a
// synthetic signal built from the PRS table. Written
// from ETSI EN 300 401 (v2.1.1) as a second transcription of its tables,
// independent of src/sdr/decoders/dab/** (it imports NOTHING from
// src/sdr/decoders; src/sdr/dsp/fft.js is the app's own FFT):
// - §14.3.2 Tables 23 and 24: the phase reference symbol (PRS);
// - §14.5 differential QPSK: z_l = z_{l−1} · y_l, y = ((1 − 2p_n) + j(1 − 2p_{n+K})) / √2;
// - §14.6.1 frequency interleaving, mode I: Π(i) = (13 Π(i−1) + 511) mod 2048;
// - §11.1.1 the mother code (K = 7, octal 133, 171, 145, 133) and §11.1.2
//   Table 13 puncturing (PI_16 ×21, PI_15 ×3, PI_X) for the FIC (§11.2);
// - §10 energy dispersal (x^9 + x^5 + 1, all ones);
// - §5.2.1 the FIB (30 bytes + CRC-16, x^16 + x^12 + x^5 + 1, init all
//   ones, sent inverted) and §5.2.2 / §6, §8 the FIG fields used below;
// - mode I timing (§14.2, Table 38): Tu 2048, guard 504, Ts 2552, null
//   2656, 76 symbols, 196 608 samples (96 ms) at 2.048 MS/s.
import { FFT } from '@/sdr/dsp/fft.js';

export const FS = 2_048_000;
export const NFFT = 2048;
export const GUARD = 504;
export const TS = 2552;
export const TNULL = 2656;
export const SYMBOLS = 76;
export const K = 1536;
export const FRAME = TNULL + SYMBOLS * TS; // 196 608

/** A seeded uniform PRNG (mulberry32) and a Gaussian from it (Box–Muller). */
export function rng(seed = 1) {
  let a = seed >>> 0;
  const uni = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(uni(), 1e-12))) * Math.cos(2 * Math.PI * uni());
  return { uni, gauss };
}

// --- §14.3.2: the PRS ----------------------------------------------------
// Table 23 (mode I): [k', i, n] for each run of 32 carriers from k = −768.
const T23 = [
  [-768, 0, 1], [-736, 1, 2], [-704, 2, 0], [-672, 3, 1], [-640, 0, 3], [-608, 1, 2], [-576, 2, 2], [-544, 3, 3],
  [-512, 0, 2], [-480, 1, 1], [-448, 2, 2], [-416, 3, 3], [-384, 0, 1], [-352, 1, 2], [-320, 2, 3], [-288, 3, 3],
  [-256, 0, 2], [-224, 1, 2], [-192, 2, 2], [-160, 3, 1], [-128, 0, 1], [-96, 1, 3], [-64, 2, 1], [-32, 3, 2],
  [1, 0, 3], [33, 3, 1], [65, 2, 1], [97, 1, 1], [129, 0, 2], [161, 3, 2], [193, 2, 1], [225, 1, 0],
  [257, 0, 2], [289, 3, 2], [321, 2, 3], [353, 1, 3], [385, 0, 0], [417, 3, 2], [449, 2, 1], [481, 1, 3],
  [513, 0, 3], [545, 3, 3], [577, 2, 3], [609, 1, 0], [641, 0, 3], [673, 3, 0], [705, 2, 1], [737, 1, 1],
];
// Table 24: h_{i,j}.
const H = [
  '02000011200022110200001120002211',
  '03230130212323300323013021232330',
  '00020213220220130002021322022013',
  '01210332232121320121033223212132',
].map(s => [...s].map(Number));

/** The PRS phase of carrier k (−768..768, k ≠ 0), in quarter turns. */
export function prsQuarter(k) {
  for (const [k0, i, n] of T23) {
    if (k >= k0 && k < k0 + 32) return (H[i][k - k0] + n) & 3;
  }
  throw new Error(`no PRS carrier ${k}`);
}

const QUARTER = [[1, 0], [0, 1], [-1, 0], [0, -1]];

/** The 1536 data carriers in transmission order (k = −768..−1, 1..768). */
export const CARRIERS = (() => {
  const out = new Int32Array(K);
  let j = 0;
  for (let k = -768; k <= 768; k++) if (k !== 0) out[j++] = k;
  return out;
})();

/** §14.6.1: the carrier k = F(n) that carries QPSK symbol n. */
export const F = (() => {
  const out = new Int32Array(K);
  let pi = 0;
  let n = 0;
  for (let i = 0; i < NFFT; i++) {
    if (i > 0) pi = (13 * pi + 511) % NFFT;
    if (pi >= 256 && pi <= 1792 && pi !== 1024) out[n++] = pi - 1024;
  }
  return out;
})();

// --- §5.2: FIGs and FIBs -------------------------------------------------

class Bits {
  constructor() { this.bits = []; }
  put(value, width) {
    for (let b = width - 1; b >= 0; b--) this.bits.push(Math.floor(value / 2 ** b) % 2);
    return this;
  }
  bytes() {
    const out = new Uint8Array(Math.ceil(this.bits.length / 8));
    this.bits.forEach((b, i) => { out[i >> 3] |= b << (7 - (i & 7)); });
    return out;
  }
}

const header = (type, body) => Uint8Array.from([(type << 5) | body.length, ...body]);

/** A type 0 FIG: C/N 0, OE 0, P/D, extension; `body` the field bytes after the type 0 header byte. */
export const fig0 = (ext, fields, { pd = 0, cn = 0 } = {}) => header(0, [(cn << 7) | (pd << 5) | ext, ...fields]);

/** FIG 0/0: EId, change flags 0, alarm 0, CIF count high (5 bits) and low (8 bits). */
export const fig0_0 = ({ eid, cifHigh = 0, cifLow = 0 }) => fig0(0, new Bits().put(eid, 16).put(0, 2).put(0, 1).put(cifHigh, 5).put(cifLow, 8).bytes());

/**
 * FIG 0/1 (§6.2.1): sub-channels. `{ id, start, eep: { option, level, size } }`
 * (long form; option 0 = A, 1 = B; level 0..3 = protection 1..4) or
 * `{ id, start, uep: index }` (short form, table switch 0).
 */
export function fig0_1(subchannels) {
  const w = new Bits();
  for (const s of subchannels) {
    w.put(s.id, 6).put(s.start, 10);
    if (s.uep !== undefined) w.put(0, 1).put(0, 1).put(s.uep, 6);
    else w.put(1, 1).put(s.eep.option, 3).put(s.eep.level, 2).put(s.eep.size, 10);
  }
  return fig0(1, w.bytes());
}

/**
 * FIG 0/2 (§6.3.1): services. `{ sid, caId = 0, components: [{ tmid = 0,
 * type, subch, primary = true, ca = false }] }` (16-bit SIds, P/D 0).
 */
export function fig0_2(services) {
  const w = new Bits();
  for (const s of services) {
    w.put(s.sid, 16).put(0, 1).put(s.caId ?? 0, 3).put(s.components.length, 4);
    for (const c of s.components) {
      w.put(c.tmid ?? 0, 2).put(c.type, 6).put(c.subch, 6).put(c.primary === false ? 0 : 1, 1).put(c.ca ? 1 : 0, 1);
    }
  }
  return fig0(2, w.bytes());
}

/** FIG 0/5 (§8.1.2), short form: sub-channel → language code (TS 101 756 Table 9). */
export const fig0_5 = entries => fig0(5, entries.flatMap(e => [e.subch & 0x3f, e.language]));

/** FIG 0/9 (§8.1.3.2): ensemble LTO (half hours, sign bit 5), ECC, international table id; no extended field. */
export const fig0_9 = ({ ltoHalfHours = 0, ecc, interTable = 1 }) => fig0(9, [
  ((ltoHalfHours < 0 ? 1 : 0) << 5) | (Math.abs(ltoHalfHours) & 0x1f), ecc, interTable,
]);

/** FIG 0/10 (§8.1.3.1): MJD + UTC, long form (seconds and ms). */
export function fig0_10(ms) {
  const d = new Date(ms);
  const mjd = Math.floor(ms / 86_400_000) + 40_587;
  const w = new Bits().put(0, 1).put(mjd, 17).put(0, 1).put(0, 1).put(1, 1)
    .put(d.getUTCHours(), 5).put(d.getUTCMinutes(), 6).put(d.getUTCSeconds(), 6).put(d.getUTCMilliseconds(), 10);
  return fig0(10, w.bytes());
}

/** FIG 0/17 (§8.1.5, v2.1.1 layout: SId, S/D, rfa/rfu, rfa 3 bits, international code 5 bits). */
export const fig0_17 = entries => fig0(17, entries.flatMap(e => [e.sid >> 8, e.sid & 0xff, 0, e.pty & 0x1f]));

/** A label in EBU Latin (charset 0): 16 characters, plain ASCII letters only, space padded. */
function label16(text) {
  const out = new Uint8Array(16).fill(0x20);
  for (let i = 0; i < Math.min(16, text.length); i++) out[i] = text.charCodeAt(i);
  return out;
}

/** FIG 1/0 (§8.1.13): ensemble label; `flags` the character flag field (16 bits). */
export const fig1_0 = ({ eid, label, flags = 0xff00 }) => header(1, [0x00, eid >> 8, eid & 0xff, ...label16(label), flags >> 8, flags & 0xff]);

/** FIG 1/1 (§8.1.14.1): programme service label. */
export const fig1_1 = ({ sid, label, flags = 0xff00 }) => header(1, [0x01, sid >> 8, sid & 0xff, ...label16(label), flags >> 8, flags & 0xff]);

/** CRC-16 (x^16 + x^12 + x^5 + 1), register all ones, MSB first; the FIB carries it inverted. */
export function crc16(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc ^ 0xffff;
}

/** A FIB: the FIGs, the end marker 0xFF and 0x00 padding when shorter than 30 bytes, then the CRC. */
export function fib(figs) {
  const out = new Uint8Array(32);
  let at = 0;
  for (const f of figs) {
    if (at + f.length > 30) throw new Error('FIB overflow');
    out.set(f, at);
    at += f.length;
  }
  if (at < 30) out[at] = 0xff;
  const c = crc16(out.subarray(0, 30));
  out[30] = c >> 8;
  out[31] = c & 0xff;
  return out;
}

// --- §10, §11: energy dispersal, the code, puncturing --------------------

/** §10: the PRBS (x^9 + x^5 + 1, all ones) as `n` bits. */
export function prbs(n) {
  const out = new Uint8Array(n);
  let reg = 0x1ff;
  for (let i = 0; i < n; i++) {
    const b = ((reg >> 8) ^ (reg >> 4)) & 1;
    out[i] = b;
    reg = ((reg << 1) | b) & 0x1ff;
  }
  return out;
}

const POLYS = [0o133, 0o171, 0o145, 0o133];
const parity = v => { let x = v; let p = 0; while (x) { p ^= x & 1; x >>= 1; } return p; };

/** §11.1.1: input bits (6 zero tail bits appended) → 4 coded bits per input bit. */
export function convEncode(bits) {
  const out = new Uint8Array((bits.length + 6) * 4);
  let reg = 0;
  for (let i = 0; i < bits.length + 6; i++) {
    const a = i < bits.length ? bits[i] : 0;
    reg = ((reg >> 1) | (a << 6)) & 0x7f;
    for (let j = 0; j < 4; j++) out[i * 4 + j] = parity(reg & POLYS[j]);
  }
  return out;
}

// Table 13 PI_x as the count kept of each 4 bits (the vector's 1s are always first in a group).
const PI_COUNTS = {
  15: [3, 3, 3, 3, 3, 3, 3, 2],
  16: [3, 3, 3, 3, 3, 3, 3, 3],
};

/** §11.2 (mode I FIC): 3096 coded bits → 2304 (PI_16 ×21 blocks, PI_15 ×3, PI_X on the tail 24). */
export function punctureFic(coded) {
  const out = [];
  let at = 0;
  const block = (counts, nBlocks) => {
    for (let b = 0; b < nBlocks; b++) {
      for (let g = 0; g < 32; g++) {
        const c = counts[g % 8];
        for (let j = 0; j < c; j++) out.push(coded[at + j]);
        at += 4;
      }
    }
  };
  block(PI_COUNTS[16], 21);
  block(PI_COUNTS[15], 3);
  for (let g = 0; g < 6; g++) { out.push(coded[at], coded[at + 1]); at += 4; }
  return Uint8Array.from(out);
}

/** Three FIBs (96 bytes) → the 2304 FIC bits of one CIF. */
export function encodeFicGroup(fibs3) {
  const bits = new Uint8Array(768);
  fibs3.forEach((f, i) => { for (let b = 0; b < 256; b++) bits[i * 256 + b] = (f[b >> 3] >> (7 - (b & 7))) & 1; });
  const p = prbs(768);
  for (let i = 0; i < 768; i++) bits[i] ^= p[i];
  return punctureFic(convEncode(bits));
}

// --- §14: the frame ------------------------------------------------------

const ifft = new FFT(NFFT);

/**
 * One frame: 12 FIBs (the FIC), then 72 symbols of MSC bits from `rnd`.
 * Returns 196 608 complex samples, amplitude so the frame's RMS is `rms`
 * (outside the null symbol).
 */
export function dabFrame(fibs12, { rnd = rng(7), rms = 0.25 } = {}) {
  const fic = new Uint8Array(3 * 2 * K);
  for (let g = 0; g < 4; g++) fic.set(encodeFicGroup(fibs12.slice(g * 3, g * 3 + 3)), g * 2304);
  const I = new Float32Array(FRAME);
  const Q = new Float32Array(FRAME);
  const zr = new Float64Array(K);
  const zi = new Float64Array(K);
  // PRS
  for (let j = 0; j < K; j++) {
    const [r, i] = QUARTER[prsQuarter(CARRIERS[j])];
    zr[j] = r;
    zi[j] = i;
  }
  const scale = (rms * NFFT) / Math.sqrt(K);
  const fr = new Float32Array(NFFT);
  const fi = new Float32Array(NFFT);
  const tr = new Float32Array(NFFT);
  const ti = new Float32Array(NFFT);
  const carrierIndex = k => (k < 0 ? k + 768 : k + 767);
  const emit = l => {
    fr.fill(0);
    fi.fill(0);
    for (let j = 0; j < K; j++) {
      const bin = (CARRIERS[j] + NFFT) % NFFT;
      fr[bin] = zr[j];
      fi[bin] = zi[j];
    }
    ifft.inverse(fr, fi, tr, ti);
    const at = TNULL + l * TS;
    for (let n = 0; n < TS; n++) {
      const m = (n - GUARD + NFFT) % NFFT;
      I[at + n] = tr[m] * scale;
      Q[at + n] = ti[m] * scale;
    }
  };
  emit(0);
  const p = new Uint8Array(2 * K);
  for (let l = 1; l < SYMBOLS; l++) {
    if (l <= 3) p.set(fic.subarray((l - 1) * 2 * K, l * 2 * K));
    else for (let n = 0; n < 2 * K; n++) p[n] = rnd.uni() < 0.5 ? 1 : 0;
    for (let n = 0; n < K; n++) {
      const j = carrierIndex(F[n]);
      const yr = 1 - 2 * p[n];
      const yi = 1 - 2 * p[n + K];
      const r = (zr[j] * yr - zi[j] * yi) / Math.SQRT2;
      const i = (zr[j] * yi + zi[j] * yr) / Math.SQRT2;
      zr[j] = r;
      zi[j] = i;
    }
    emit(l);
  }
  return { I, Q, ficBits: fic };
}

/**
 * A test ensemble's FIGs: an ensemble (EId, label, ECC, LTO, time) and its
 * services. Returns 12 FIBs per frame, cycling through the FIGs.
 */
export function ensembleFigs({ eid = 0x3001, label = 'TEST MUX', ecc = 0xe2, ltoHalfHours = 2, utcMs = Date.UTC(2026, 9, 29, 12, 0, 0), services = TEST_SERVICES } = {}) {
  const figs = [
    fig0_0({ eid }),
    fig0_1(services.map(s => s.subchannel)),
    ...services.map(s => fig0_2([{ sid: s.sid, caId: s.caId, components: [s.component] }])),
    fig0_9({ ltoHalfHours, ecc }),
    fig0_10(utcMs),
    fig0_5(services.filter(s => s.language !== undefined).map(s => ({ subch: s.subchannel.id, language: s.language }))),
    fig0_17(services.filter(s => s.pty !== undefined).map(s => ({ sid: s.sid, pty: s.pty }))),
    fig1_0({ eid, label }),
    ...services.map(s => fig1_1({ sid: s.sid, label: s.label })),
  ];
  return figs;
}

/** Three services: an EEP 3-A 96 kbit/s DAB+ one, a UEP MP2 one, a CA-flagged DAB+ one; and a stream-data one. */
export const TEST_SERVICES = Object.freeze([
  { sid: 0x3101, label: 'RADIO ONE', pty: 10, language: 0x20, subchannel: { id: 1, start: 0, eep: { option: 0, level: 2, size: 72 } }, component: { type: 63, subch: 1 } },
  { sid: 0x3102, label: 'RADIO TWO', pty: 1, subchannel: { id: 2, start: 72, uep: 24 }, component: { type: 0, subch: 2 } },
  { sid: 0x3103, label: 'SECRET', subchannel: { id: 3, start: 120, eep: { option: 1, level: 1, size: 21 } }, component: { type: 63, subch: 3, ca: true } },
  { sid: 0x3104, label: 'DATA', subchannel: { id: 4, start: 141, eep: { option: 0, level: 3, size: 4 } }, component: { tmid: 1, type: 5, subch: 4 } },
]);

/** Packs FIGs into FIBs (greedy, in order), cycling, `count` FIBs. */
export function packFibs(figs, count, startAt = 0) {
  const out = [];
  let k = startAt;
  for (let f = 0; f < count; f++) {
    const list = [];
    let used = 0;
    for (;;) {
      const g = figs[k % figs.length];
      if (used + g.length > 30) break;
      list.push(g);
      used += g.length;
      k += 1;
      if (list.length >= figs.length) break;
    }
    out.push(fib(list));
  }
  return { fibs: out, next: k };
}

/**
 * A DAB signal of `frames` frames of the ensemble, with impairments:
 * complex AWGN at `snrDb` in 1.536 MHz, a carrier offset, a sample-clock
 * error (`ppm`, by windowed-sinc resampling), an echo `{ delay, gainDb }`
 * (samples), `lead` samples of noise first. Returns { I, Q, ficBits[] }.
 */
export function dabSignal({ frames = 4, figs = ensembleFigs(), snrDb = Infinity, offsetHz = 0, ppm = 0, echo = null, lead = 5000, seed = 11, rms = 0.25 } = {}) {
  const rnd = rng(seed);
  let next = 0;
  const n0 = lead + frames * FRAME;
  let I = new Float32Array(n0);
  let Q = new Float32Array(n0);
  const ficBits = [];
  for (let f = 0; f < frames; f++) {
    const packed = packFibs(figs, 12, next);
    next = packed.next;
    const fr = dabFrame(packed.fibs, { rnd, rms });
    I.set(fr.I, lead + f * FRAME);
    Q.set(fr.Q, lead + f * FRAME);
    ficBits.push(fr.ficBits);
  }
  if (echo) {
    const g = 10 ** (echo.gainDb / 20);
    const I2 = Float32Array.from(I);
    const Q2 = Float32Array.from(Q);
    for (let n = echo.delay; n < n0; n++) {
      I2[n] += g * I[n - echo.delay];
      Q2[n] += g * Q[n - echo.delay];
    }
    I = I2;
    Q = Q2;
  }
  if (ppm) ({ I, Q } = resample(I, Q, 1 + ppm * 1e-6));
  const n = I.length;
  if (offsetHz) {
    const w = (2 * Math.PI * offsetHz) / FS;
    for (let k = 0; k < n; k++) {
      const c = Math.cos(w * k);
      const s = Math.sin(w * k);
      const r = I[k] * c - Q[k] * s;
      Q[k] = I[k] * s + Q[k] * c;
      I[k] = r;
    }
  }
  if (Number.isFinite(snrDb)) {
    // Noise over the whole 2.048 MHz so that the part inside 1.536 MHz is rms² / SNR.
    const sigma = Math.sqrt(((rms * rms) / 10 ** (snrDb / 10)) * (FS / 1_536_000) / 2);
    for (let k = 0; k < n; k++) {
      I[k] += sigma * rnd.gauss();
      Q[k] += sigma * rnd.gauss();
    }
  }
  return { I, Q, ficBits, lead };
}

/** Resamples by `ratio` (output sample m reads input time m × ratio), a 64-tap Blackman-windowed sinc. */
const PHASES = 1024;
const TAPS = 32;
const SINC_TABLE = (() => {
  const t = new Float32Array((PHASES + 1) * 2 * TAPS);
  for (let p = 0; p <= PHASES; p++) {
    const frac = p / PHASES;
    for (let j = -TAPS + 1; j <= TAPS; j++) {
      const x = j - frac;
      const sinc = Math.abs(x) < 1e-12 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x);
      const w = 0.42 + 0.5 * Math.cos((Math.PI * x) / TAPS) + 0.08 * Math.cos((2 * Math.PI * x) / TAPS);
      t[p * 2 * TAPS + (j + TAPS - 1)] = sinc * w;
    }
  }
  return t;
})();

export function resample(I, Q, ratio) {
  const taps = TAPS;
  const n = Math.floor((I.length - 2 * taps) / ratio);
  const oI = new Float32Array(n);
  const oQ = new Float32Array(n);
  for (let m = 0; m < n; m++) {
    const t = m * ratio + taps;
    const base = Math.floor(t);
    const row = Math.round((t - base) * PHASES) * 2 * taps;
    let ar = 0;
    let ai = 0;
    for (let j = 0; j < 2 * taps; j++) {
      const h = SINC_TABLE[row + j];
      ar += I[base + j - taps + 1] * h;
      ai += Q[base + j - taps + 1] * h;
    }
    oI[m] = ar;
    oQ[m] = ai;
  }
  return { I: oI, Q: oQ };
}

/** Complex AWGN only (no DAB), `n` samples, at the level `dabSignal` uses for `snrDb`. */
export function noiseOnly(n, { seed = 5, sigma = 0.1 } = {}) {
  const rnd = rng(seed);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    I[k] = sigma * rnd.gauss();
    Q[k] = sigma * rnd.gauss();
  }
  return { I, Q };
}
