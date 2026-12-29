// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The header FEC chain: the rate-1/2 constraint-length-3 code
// (G1 = 1 + D + D^2, G2 = 1 + D^2, LSB-first input, two zero tail bits),
// the depth-24 interleave (write column-wise, read row-wise), the
// x^7 + x^4 + 1 scrambler (all-ones init) and the P_FCS CRC-CCITT judge.
// The polynomials live here; the arithmetic lives in fec/crc.js,
// fec/viterbi.js and fec/lfsr.js, which stay generic.
import { crcBits } from '../fec/crc.js';
import { lfsrSequence } from '../fec/lfsr.js';
import { createViterbi } from '../fec/viterbi.js';
import { CODED_BITS, HEADER_BITS, HEADER_BYTES, INTERLEAVE_ROWS, TAIL_BITS } from './codes.js';

/** Convolutional code: k = 3, G1 taps D^0 D^1 D^2, G2 taps D^0 D^2. */
export const CONV_K = 3;
export const CONV_G1 = 0b111;
export const CONV_G2 = 0b101;

/** P_FCS: CRC-CCITT, G(x) = x^16 + x^12 + x^5 + 1. */
export const PFCS_POLY = 0x1021;
/**
 * [JARL] 2.1.1(11)
 * gives the polynomial and cites ISO 3309 for its FCS, so P_FCS is the
 * ISO 3309 FCS-16: register preset to all ones, bits processed LSB-first
 * (reflected), the ones-complement sent, low-order byte first. fec/crc.js
 * shifts MSB-first, so each byte enters LSB-first and the register is
 * read back bit-reversed: the same division, written the other way round.
 * A real capture is still owed to confirm it.
 */
const pfcs = crcBits({ width: 16, poly: PFCS_POLY, init: 0xffff, xorOut: 0xffff });

const reverse16 = v => {
  let r = 0;
  for (let i = 0; i < 16; i++) r = (r << 1) | ((v >>> i) & 1);
  return r;
};

/** P_FCS over header bytes (the first 39 of a header; any length works). */
export function computePfcs(bytes) {
  const bits = [];
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] & 0xff;
    for (let j = 0; j < 8; j++) bits.push((byte >>> j) & 1);
  }
  return reverse16(pfcs(bits, 0, bits.length));
}

/** True when the 41 header bytes carry a matching P_FCS, low-order byte first. */
export function checkPfcs(header41) {
  if (header41.length !== HEADER_BYTES) return false;
  const want = computePfcs(header41.slice(0, 39));
  return ((header41[39] & 0xff) | ((header41[40] & 0xff) << 8)) === want;
}

/**
 * The 330-bit FEC input: every header byte LSB-first, then the two zero
 * tail bits.
 */
export function headerToInputBits(header41) {
  const out = new Array(HEADER_BITS + TAIL_BITS);
  for (let i = 0; i < HEADER_BITS; i++) out[i] = (header41[i >>> 3] >>> (i & 7)) & 1;
  out[HEADER_BITS] = 0;
  out[HEADER_BITS + 1] = 0;
  return out;
}

/** The 41 header bytes from 328 decoded bits (each byte LSB-first). */
export function inputBitsToHeader(bits328) {
  const out = new Array(HEADER_BYTES).fill(0);
  for (let i = 0; i < HEADER_BITS; i++) out[i >>> 3] |= (bits328[i] & 1) << (i & 7);
  return out;
}

/**
 * Convolutional encode, rate 1/2: output order X1 then X2 per input bit
 * (X1 odd, X2 even). Registers start at zero.
 */
export function convEncode(inputBits) {
  const out = new Array(inputBits.length * 2);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < inputBits.length; i++) {
    const a = inputBits[i] & 1;
    out[2 * i] = a ^ s1 ^ s2;
    out[2 * i + 1] = a ^ s2;
    s2 = s1;
    s1 = a;
  }
  return out;
}

/**
 * Interleave: write the 660 coded bits column-wise, top to bottom, into 24
 * rows; read the stream row-wise, left to right. Rows 0–11
 * hold 28 bits, rows 12–23 hold 27; the stream opens with bits
 * 0, 24, 48, 72, ….
 */
export function interleave(coded) {
  const out = new Array(CODED_BITS);
  let at = 0;
  for (let r = 0; r < INTERLEAVE_ROWS; r++) {
    for (let i = r; i < CODED_BITS; i += INTERLEAVE_ROWS) out[at++] = coded[i] & 1;
  }
  return out;
}

/** De-interleave: the inverse of interleave(). */
export function deinterleave(stream) {
  const out = new Array(CODED_BITS);
  let at = 0;
  for (let r = 0; r < INTERLEAVE_ROWS; r++) {
    for (let i = r; i < CODED_BITS; i += INTERLEAVE_ROWS) out[i] = stream[at++] & 1;
  }
  return out;
}

/**
 * The header scrambler sequence: S(x) = x^7 + x^4 + 1, all-ones init,
 * re-initialised at the radio-header start; transmit = data XOR sequence
 * (the standard Fibonacci wiring of S(x)).
 */
export function scramblerBits(length) {
  return Array.from(lfsrSequence({ width: 7, taps: [4, 0], init: 0x7f }, length));
}

/** XOR `bits` with the scrambler sequence (scramble = descramble). */
export function scramble(bits, offset = 0) {
  const seq = scramblerBits(offset + bits.length).slice(offset);
  return bits.map((b, i) => (b & 1) ^ seq[i]);
}

const viterbi = createViterbi({ k: CONV_K, polys: [CONV_G1, CONV_G2] });

/**
 * Decode one 660-bit header block: de-interleave, descramble, Viterbi
 * (terminated), P_FCS judge. The Viterbi output is never trusted on its
 * own: `ok` needs the P_FCS pass.
 * @returns {{ ok: boolean, header: number[]|null, corrected: number }}
 */
export function decodeHeaderBlock(stream660) {
  const coded = deinterleave(scramble(stream660));
  const soft = new Int8Array(CODED_BITS);
  for (let i = 0; i < CODED_BITS; i++) soft[i] = (coded[i] & 1) === 1 ? 127 : -127;
  const decided = Array.from(viterbi.decode(soft));
  // A fix count proxy: the coded bits the Viterbi decision disagrees with.
  const recoded = convEncode(decided);
  let corrected = 0;
  for (let i = 0; i < CODED_BITS; i++) if ((recoded[i] & 1) !== (coded[i] & 1)) corrected++;
  const header = inputBitsToHeader(decided.slice(0, HEADER_BITS));
  const ok = checkPfcs(header);
  return { ok, header: ok ? header : null, corrected };
}
