// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// Test signals for the `vdl2` decoder: a second reading of
// the clean-room specification (parts A and B) that imports nothing from src/sdr/decoders/**.
// AVLC frames (part B) → burst bits (part A: header FEC,
// RS(255,249) rows, interleaver, scrambler) → D8PSK symbols with the ramp
// and unique word → raised-cosine (α 0.6) IQ with a carrier offset, a
// symbol-rate error and complex white noise at an SNR in 25 kHz.

// --- part B ---------------------------------------------------------------

/** A 27-bit address and its bit 2 (A/G or C/R) → four octets, the last with the extension bit. */
export function addressOctets(a, bit2) {
  const o = [0, 0, 0, 0];
  for (let i = 1; i <= 27; i++) {
    if (!((a >> (i - 1)) & 1)) continue;
    if (i <= 7) o[3] |= 1 << (9 - i - 1);
    else if (i <= 14) o[2] |= 1 << (16 - i - 1);
    else if (i <= 21) o[1] |= 1 << (23 - i - 1);
    else o[0] |= 1 << (30 - i - 1);
  }
  if (bit2) o[0] |= 0x02;
  o[3] |= 0x01;
  return o;
}

/** The FCS-16 of the body, bit by bit (LSB-first register), complemented; returns [low, high]. */
export function fcs16(bytes) {
  let crc = 0xffff;
  for (const byte of bytes) {
    for (let k = 0; k < 8; k++) {
      const f = (crc ^ (byte >> k)) & 1;
      crc >>>= 1;
      if (f) crc ^= 0x8408;
    }
  }
  const fcs = crc ^ 0xffff;
  return [fcs & 0xff, fcs >> 8];
}

/**
 * One AVLC frame's octets with its FCS. `dst` / `src` are `{ type, addr }`
 * (type 1 aircraft, 4 / 5 ground, 7 all stations), `ag` the A/G bit, `cr` the C/R bit.
 */
export function avlcFrame({ dst, src, ag = 1, cr = 0, control = 0x03, info = [] }) {
  const body = [
    ...addressOctets((dst.type << 24) | dst.addr, ag),
    ...addressOctets((src.type << 24) | src.addr, cr),
    control,
    ...info,
  ];
  return [...body, ...fcs16(body)];
}

/** Frames → flag, each frame LSB first with zero insertion after five 1s, flag between and after. */
export function avlcBits(frames) {
  const out = [0, 1, 1, 1, 1, 1, 1, 0];
  for (const frame of frames) {
    let ones = 0;
    for (const byte of frame) {
      for (let k = 0; k < 8; k++) {
        const b = (byte >> k) & 1;
        out.push(b);
        if (b) {
          ones += 1;
          if (ones === 5) {
            out.push(0);
            ones = 0;
          }
        } else ones = 0;
      }
    }
    out.push(0, 1, 1, 1, 1, 1, 1, 0);
  }
  return out;
}

// --- part A ---------------------------------------------------------------

const GF = (() => {
  const exp = new Array(512);
  const log = new Array(256);
  let x = 1;
  for (let i = 0; i < 255; i++) {
    exp[i] = x;
    log[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x187;
  }
  for (let i = 255; i < 512; i++) exp[i] = exp[i - 255];
  return { mul: (a, b) => (a && b ? exp[log[a] + log[b]] : 0) };
})();
/** g(x), highest degree first, as written in the specification. */
const G = [1, 0xd9, 0x63, 0x3e, 0xd9, 0x82, 0x17];

/** The six checks of a block (≤ 249 octets, zero filled), by polynomial long division. */
export function rsChecks(data) {
  const m = new Array(249 + 6).fill(0);
  data.forEach((d, i) => { m[i] = d; });
  for (let i = 0; i < 249; i++) {
    const c = m[i];
    if (!c) continue;
    for (let k = 1; k < 7; k++) m[i + k] ^= GF.mul(c, G[k]);
  }
  return m.slice(249);
}

const checksFor = n => (n <= 2 ? 0 : n <= 30 ? 2 : n <= 67 ? 4 : 6);

/** The five parity bits (P1 first) of v = [R1 R2 R3 TL1 … TL17]. */
export function headerFec(v) {
  const H = ['00000000111111111111', '00111111000011111111', '11000111001100001111', '11011011010100110011', '01101001111001010101'];
  return H.map(row => v.reduce((p, b, j) => p ^ (b & Number(row[j])), 0));
}

/** n PN bits from the burst start. */
export function pnBits(n) {
  const T = [1, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1]; // T1 … T15
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = T[0] ^ T[14];
    out.push(f);
    for (let k = 14; k > 0; k--) T[k] = T[k - 1];
    T[0] = f;
  }
  return out;
}

/**
 * The AVLC bit stream (TL bits) → the scrambled bits after the
 * unique word (reserved symbol, TL, FEC, interleaved data, pad).
 * `corrupt(octetsOnAir)` may alter the on-air octets (RS tests).
 */
export function burstBits(avlc, { corrupt = null, tlOverride = null } = {}) {
  const tl = avlc.length;
  const c = Math.ceil(tl / 1992);
  const rows = [];
  for (let i = 0; i < c; i++) {
    const from = i * 1992;
    const bits = avlc.slice(from, Math.min(tl, from + 1992));
    const n = Math.ceil(bits.length / 8);
    const data = new Array(n).fill(0);
    bits.forEach((b, k) => { data[k >> 3] |= b << (7 - (k & 7)); });
    rows.push({ data, n, checks: rsChecks(data), sent: checksFor(n) });
  }
  let onAir = [];
  for (let j = 0; j < 255; j++) {
    for (const r of rows) {
      if (j < r.n) onAir.push(r.data[j]);
      else if (j >= 249 && j - 249 < r.sent) onAir.push(r.checks[j - 249]);
    }
  }
  if (corrupt) onAir = corrupt(onAir.slice());
  const t = tlOverride ?? tl;
  const v = [0, 0, 0, ...Array.from({ length: 17 }, (_, i) => (t >> i) & 1)];
  const bits = [...v, ...headerFec(v)];
  for (const o of onAir) for (let k = 7; k >= 0; k--) bits.push((o >> k) & 1);
  while (bits.length % 3) bits.push(0);
  const pn = pnBits(bits.length);
  return bits.map((b, i) => b ^ pn[i]);
}

/** Table 6-1: X Y Z → n. */
const GRAY = { '000': 0, '001': 1, '011': 2, '010': 3, '110': 4, '111': 5, '101': 6, '100': 7 };
const UW = '000 010 011 110 000 001 101 110 001 100 011 111 101 111 100 010'.split(' ');

/** A burst's phase changes n: 5 ramp '000' symbols, the unique word, then the data triplets. */
export function burstSymbols(bitsAfterUw) {
  const out = [0, 0, 0, 0, 0, ...UW.map(t => GRAY[t])];
  for (let i = 0; i < bitsAfterUw.length; i += 3) out.push(GRAY[bitsAfterUw.slice(i, i + 3).join('')]);
  return out;
}

/** Builds one burst's symbols from AVLC frames (octet arrays). */
export const vdl2BurstSymbols = (frames, options) => burstSymbols(burstBits(avlcBits(frames), options));

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13; s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5; s >>>= 0;
    return s / 4294967296;
  };
}

const rc = t => {
  // Raised cosine, α = 0.6, t in symbols.
  const a = 0.6;
  const sinc = t === 0 ? 1 : Math.sin(Math.PI * t) / (Math.PI * t);
  const d = 1 - (2 * a * t) ** 2;
  if (Math.abs(d) < 1e-9) return (Math.PI / 4) * sinc;
  return (sinc * Math.cos(Math.PI * a * t)) / d;
};

/**
 * IQ at `rateHz` with bursts `[{ symbols, atSec }]` (each phase from 0),
 * a carrier offset, a symbol-rate error in ppm, a rotation sense (−1 =
 * inverted spectrum) and noise for `snrDb` in 25 kHz (`null`: none).
 */
export function vdl2Iq({ bursts, seconds, rateHz = 105_000, offsetHz = 0, ppm = 0, snrDb = null, seed = 1, amplitude = 0.3, sense = 1 }) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const rs = 10_500 * (1 + ppm * 1e-6);
  for (const { symbols, atSec } of bursts) {
    let phase = 0;
    const ph = symbols.map(s => (phase += (s * Math.PI) / 4));
    const s0 = Math.round(atSec * rateHz);
    const s1 = Math.min(n, s0 + Math.ceil(((symbols.length + 6) * rateHz) / rs));
    for (let i = Math.max(0, s0 - Math.ceil((6 * rateHz) / rs)); i < s1; i++) {
      const t = ((i - s0) * rs) / rateHz; // in symbols from the first
      const k0 = Math.max(0, Math.ceil(t - 6));
      const k1 = Math.min(symbols.length - 1, Math.floor(t + 6));
      let re = 0;
      let im = 0;
      for (let k = k0; k <= k1; k++) {
        const h = rc(t - k);
        re += h * Math.cos(ph[k]);
        im += h * Math.sin(ph[k]);
      }
      I[i] += amplitude * re;
      Q[i] += amplitude * sense * im;
    }
  }
  if (offsetHz) {
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * offsetHz * i) / rateHz;
      const c = Math.cos(a);
      const s = Math.sin(a);
      const r = I[i] * c - Q[i] * s;
      Q[i] = I[i] * s + Q[i] * c;
      I[i] = r;
    }
  }
  if (snrDb !== null) {
    // Burst power ≈ amplitude² (RC Nyquist pulses, unit symbols); noise power in 25 kHz = that / SNR.
    const sigma = Math.sqrt(((amplitude ** 2) / 10 ** (snrDb / 10)) * (rateHz / 25_000) / 2);
    const r = rng(seed);
    for (let i = 0; i < n; i++) {
      const u = Math.max(1e-12, r());
      const v = r();
      const m = sigma * Math.sqrt(-2 * Math.log(u));
      I[i] += m * Math.cos(2 * Math.PI * v);
      Q[i] += m * Math.sin(2 * Math.PI * v);
    }
  }
  return { I, Q, rateHz };
}

/** Cuts IQ into blocks of `size` samples (copies, as a transport would hand them over). */
export function iqBlocks({ I, Q }, size = 4096) {
  const out = [];
  for (let at = 0; at < I.length; at += size) out.push({ I: I.slice(at, at + size), Q: Q.slice(at, at + size) });
  return out;
}

/** An AOA information field: two header octets, then an ACARS block (covered bytes + BCS + DEL), SOH first. */
export function aoaInfo({ header = [0xff, 0xff], covered, bcs, soh = true, bcsBytes = true }) {
  const hexBytes = h => h.match(/../g).map(x => parseInt(x, 16));
  const cov = typeof covered === 'string' ? hexBytes(covered) : covered;
  return [...header, ...(soh ? [0x01] : []), ...cov, ...(bcsBytes ? [bcs & 0xff, bcs >> 8, 0x7f] : [])];
}
