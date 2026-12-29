// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The PHY's protocol constants: the RCPC mother code and
// its puncturing maps, the (K,a) interleavers, the scrambling recurrence,
// and the block-code/CRC parameters. Decoding runs through
// fec/blockCode.js, fec/crc.js, fec/puncture.js and fec/viterbi.js, which
// stay generic: every matrix, polynomial, mask and map lives
// here, including the TETRA-only preset the CRC needs.
import { createBlockCode } from '../fec/blockCode.js';
import { crcBits } from '../fec/crc.js';
import { depuncture } from '../fec/puncture.js';

// ---- The RCPC mother code ----------------------------------
// A 16-state (K = 5) rate-1/4 code. ETSI writes the generators as D
// polynomials; the repo integer holds delay D^j in bit (K−1−j), so D^0
// (the current input) is the top bit (the binding conversion;
// fec/viterbi.js JSDoc). All four generators tap both ends, so the
// butterfly fast path of fec/viterbi.js applies.

/** Constraint length of the mother code. */
export const RCPC_K = 5;
/** Generator polynomials in repo form, soft order G1…G4. */
export const RCPC_POLYS = Object.freeze([25, 23, 29, 27]);
/** Zero tail bits every chain appends to flush the encoder. */
export const RCPC_TAILS = 4;

// ---- Puncturing -------------------------------------------
// Per 8 mother-code outputs (2 input bits) the kept 1-based positions are
// P of [392-2 8.7]. The TCH rates slip one extra puncture every `every`
// type-3 outputs: i = j + (j−1) div every ([392-2 8.10,
// 8.11]). TCH is blanked and never decoded, but the formulae are
// implemented so the check covers every puncturing.
const PUNCTURE = Object.freeze({
  '2/3': Object.freeze({ t: 3, p: Object.freeze([1, 2, 5]), every: Infinity }),
  '1/3': Object.freeze({ t: 6, p: Object.freeze([1, 2, 3, 5, 6, 7]), every: Infinity }),
  '292/432': Object.freeze({ t: 3, p: Object.freeze([1, 2, 5]), every: 65 }),
  '148/432': Object.freeze({ t: 6, p: Object.freeze([1, 2, 3, 5, 6, 7]), every: 35 }),
});

/** The punctured rates. */
export const PUNCTURE_RATES = Object.freeze(Object.keys(PUNCTURE));

/**
 * Kept mother-code positions for `rate` over `motherLen` outputs.
 * Type-3 index j (0-based) reads mother index k (0-based) with
 * i = j + floor(j / every) (skipped for the base rates),
 * g = i div t, k = 8·g + P[i mod t] − 1 (0-based form).
 * @returns {Uint8Array} 1 at kept positions, 0 at punctured ones.
 */
export function punctureKeep(rate, motherLen) {
  const spec = PUNCTURE[rate];
  if (!spec) throw new Error(`tetra puncture: unknown rate ${rate}`);
  if (!Number.isInteger(motherLen) || motherLen <= 0 || motherLen % 4 !== 0) {
    throw new Error('tetra puncture: motherLen must be a positive multiple of 4');
  }
  const keep = new Uint8Array(motherLen);
  const { t, p, every } = spec;
  for (let j = 0; ; j++) {
    const i = Number.isFinite(every) ? j + Math.floor(j / every) : j;
    const k = 8 * Math.floor(i / t) + (p[i % t] - 1);
    if (k >= motherLen) break;
    keep[k] = 1;
  }
  return keep;
}

/**
 * Depuncture received type-3 soft bits to the mother-code grid (soft 0 at
 * every punctured position, the fec/viterbi.js convention), via
 * fec/puncture.js.
 */
export function depunctureRate(soft3, rate, motherLen) {
  const keep = punctureKeep(rate, motherLen);
  let kept = 0;
  for (let j = 0; j < keep.length; j++) kept += keep[j];
  if (soft3.length !== kept) throw new Error(`tetra depuncture: ${rate} over ${motherLen} keeps ${kept} bits, not ${soft3.length}`);
  return depuncture(soft3, { motherN: 4, period: motherLen, pattern: keep, length: motherLen });
}

// ---- Interleaving -------------------------------------------
// b4(k) = b3(i) with k = 1 + ((a·i) mod K), i = 1 … K ([392-2 8.34]).
// AACH has none (b4 = b2). The N-block diagonal interleave of the TCH rows
// is not implemented (blanked).

/** (K, a) per π/4-DQPSK signalling channel. */
export const INTERLEAVERS = Object.freeze({
  bsch: Object.freeze({ k: 120, a: 11 }),
  schHd: Object.freeze({ k: 216, a: 101 }),
  schF: Object.freeze({ k: 432, a: 103 }),
});

function checkInterleaver(bits, { k, a }) {
  if (!Number.isInteger(k) || !Number.isInteger(a) || bits.length !== k) {
    throw new Error('tetra interleave: bits must hold exactly K bits');
  }
}

/** Type-3 to type-4. */
export function interleave(bits3, { k, a }) {
  checkInterleaver(bits3, { k, a });
  const out = new Uint8Array(k);
  for (let j = 0; j < k; j++) out[(a * (j + 1)) % k] = bits3[j] & 1;
  return out;
}

/** Type-4 to type-3, the inverse map (the spec's convention). */
export function deinterleave(bits4, { k, a }) {
  checkInterleaver(bits4, { k, a });
  const out = new Uint8Array(k);
  for (let j = 0; j < k; j++) out[j] = bits4[(a * (j + 1)) % k] & 1;
  return out;
}

// ---- Scrambling ----------------------------------------------
// p(k) = XOR of p(k−i) over i in TAPS, with p(−31) = p(−30) = 1 and
// p(−29…0) = e(30)…e(1) ([392-2 8.39–8.42]). BSCH uses all-zero e
// (predefined scrambling); other channels use e from figure 23.5 (MCC,
// MNC, colour code; bsch.js extendedColourCode), so this
// takes the 30-bit extended colour code e(1) first and implements the
// 32-stage recurrence directly: fec/lfsr.js is
// frozen at width ≤ 30 with an integer init, and this
// register is 32 stages wide.

/** Connection-polynomial taps, without x^32. */
export const SCRAMBLER_TAPS = Object.freeze([1, 2, 4, 5, 7, 8, 10, 11, 12, 16, 22, 23, 26, 32]);

/**
 * The scrambling sequence p(1…length) for the extended colour code `e`
 * (30 bits, e(1) first). b5(k) = b4(k) + p(k), so the same bits
 * descramble.
 */
export function scramblingBits(e30, length) {
  if (!(e30 instanceof Uint8Array) && !Array.isArray(e30)) throw new Error('tetra scrambler: e must hold 30 bits');
  if (e30.length !== 30) throw new Error('tetra scrambler: e must hold 30 bits');
  if (!Number.isInteger(length) || length < 0) throw new Error('tetra scrambler: length must be a non-negative integer');
  // p(m) lives at index m + 31; p(−31) = p(−30) = 1, p(−29…0) = e(30)…e(1).
  const p = new Uint8Array(32 + length);
  p[0] = 1;
  p[1] = 1;
  for (let m = -29; m <= 0; m++) p[m + 31] = e30[-m] & 1;
  for (let k = 1; k <= length; k++) {
    let v = 0;
    for (const u of SCRAMBLER_TAPS) v ^= p[(k - u) + 31];
    p[k + 31] = v;
  }
  return p.slice(32);
}

/** The all-zero extended colour code: the BSCH predefined scrambling. */
export const BSCH_E = new Uint8Array(30);

// ---- The shortened RM(30,14) code ------------------------------
// Systematic G = [I14 | P] with the 14×16 P of [392-2 8.13], read left to
// right as a binary number (BO-1, the fec/blockCode.js convention).
// AACH only (14 → 30, no interleave). P is transcribed from the rendered
// EN 300 392-2 V3.8.1 page 130 (seven rows of the spec's text
// extraction were shifted; the old matrix had dmin 6, the printed one has
// dmin 8, as a shortened RM(32,16) must). Radius 2 with a syndrome table
// over 1 + 30 + 435 patterns; every pattern up to weight 5 is detected,
// none miscorrected (2 + 5 < 8).
const RM_P = Object.freeze([
  '1001101101100000',
  '0010110111100000',
  '1111110000100000',
  '1110000000111100',
  '1001100000111010',
  '0101010000110110',
  '0010110000101110',
  '1111111111011111',
  '1000001100111001',
  '0100001010110101',
  '0010000110101101',
  '0001001001110011',
  '0000100101101011',
  '0000010011100111',
]);

/** Generator rows, BO-1 integers. */
export const RM_GENERATOR = Object.freeze(RM_P.map((row, j) => ((1 << (29 - j)) | parseInt(row, 2)) >>> 0));

/** The AACH code. */
export const RM_30_14 = createBlockCode({ n: 30, k: 14, generator: Uint32Array.from(RM_GENERATOR), radius: 2 });

// ---- The CRC-16 / FCS ------------------------------------------
// G(X) = X^16 + X^12 + X^5 + 1 ([392-2 8.16]); the encoding of [392-2
// 8.14–8.18] presets the register with X^{K1}·ΣX^i, which no single
// crcBits init expresses (the equivalent init moves with K1), so the
// TETRA-only preset lives here: flip the first 16 info bits, run the
// generic division, complement the remainder. K1 = 60 (BSCH → 76), 124
// (SCH/HD, BNCH, STCH → 140), 268 (SCH/F → 284).

/** G(X) without its x^16 term, MSB-first. */
export const TETRA_CRC_POLY = 0x1021;

const crcEngine = crcBits({ width: 16, poly: TETRA_CRC_POLY, init: 0, xorOut: 0xffff });

/**
 * The 16 FCS bits of K1 info bits per [392-2 8.14–8.18], as an integer
 * reading f(0) first (ascending). The receiver recomputes this from the
 * received info and compares: a block is `ok` only on equality.
 *
 * Presentation (binding, pinned by both worked numbers): the serial
 * division of the first-16-flipped stream yields 0xD64E over "123456789"
 * and 0x4864 over the worked SYNC block MSB-first; the spec's check value 0x726B
 * and sent order 0100100001100100 (f(15) first) are their bit reversals,
 * so the integer is reversed here. Feeding with the all-ones init would
 * express the same preset (zero-evolution from 0xFFFF multiplies by
 * X^K1·ΣX^i, the 8.15 preset term, for every K1), but the flip keeps the
 * 8.14–8.18 equations literal.
 */
export function tetraFcs(info) {
  if (!(info instanceof Uint8Array) && !Array.isArray(info)) throw new Error('tetra FCS: info must hold K1 bits');
  if (info.length < 16) throw new Error('tetra FCS: info must hold at least 16 bits');
  const fed = Uint8Array.from(info, b => b & 1);
  for (let i = 0; i < 16; i++) fed[i] ^= 1;
  const msb = crcEngine(fed);
  let out = 0;
  for (let i = 0; i < 16; i++) out |= ((msb >> i) & 1) << (15 - i);
  return out >>> 0;
}

/**
 * Whether an info + 16-FCS-bit block passes its check. On air the FCS
 * follows the info f(15) first (b2(K1+j) = f(16−j)), i.e. the integer's
 * bits LSB-first under the ascending presentation above.
 */
export function tetraCheckFcs(block) {
  if (!(block instanceof Uint8Array) && !Array.isArray(block)) return false;
  if (block.length < 17) return false;
  const info = block.slice(0, block.length - 16);
  const fcs = block.slice(block.length - 16);
  const want = tetraFcs(info);
  for (let i = 0; i < 16; i++) if (((want >> i) & 1) !== (fcs[i] & 1)) return false;
  return true;
}
