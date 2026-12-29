// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The
// per-frame FEC chains: CRC-7/CRC-8 judges, the Hamming(12,8) code with its
// generator rows, the x^9 + x^5 + 1 scrambler and the TCH/MI interleavers.
// The CRC division and the LFSR recurrence run through fec/crc.js and
// fec/lfsr.js; every polynomial, row and map lives
// here. The spec's convention: radius 1 single-error correction per Hamming byte;
// the CRC after it is the judge.
import { crcBits } from '../fec/crc.js';
import { lfsrSequence } from '../fec/lfsr.js';

/** CCH/END CRC-7: x^7 + x^3 + 1, no init/inversion. */
export const crc7 = crcBits({ width: 7, poly: 0x09, init: 0, xorOut: 0 });
/** MI/HI/appended-data CRC-8: x^8 + x^2 + x + 1, no init/inversion. */
export const crc8 = crcBits({ width: 8, poly: 0x07, init: 0, xorOut: 0 });

/**
 * Hamming(12,8) generator rows (computed from table 7.2,
 * BO-1 hex, MSB = X7 first). Row i is the codeword for the info word with
 * only info bit i set (row 7 covers the constant-1 position, whose parity
 * contribution is zero, so the all-zero info word encodes to 0x000).
 */
export const HAMMING_ROWS = Object.freeze([0x80e, 0x407, 0x20a, 0x105, 0x08b, 0x04c, 0x026, 0x013]);

/** 8 info bits (MSB first, element 0 = X7) → 12-bit codeword as an integer. */
export function hammingEncode(info8) {
  let word = 0;
  for (let i = 0; i < 8; i++) {
    if (info8[i] & 1) word ^= HAMMING_ROWS[i];
  }
  return word >>> 0;
}

/** 12-bit codeword integer → 8 info bits (MSB first). */
export function codewordToBits(word) {
  const out = new Array(12);
  for (let i = 11; i >= 0; i--) {
    out[i] = word & 1;
    word >>>= 1;
  }
  return out;
}

/** 12 bits (MSB first) → codeword integer. */
export function bitsToCodeword(bits12) {
  let word = 0;
  for (let i = 0; i < 12; i++) word = (word << 1) | (bits12[i] & 1);
  return word >>> 0;
}

const CODEBOOK = (() => {
  const map = new Map();
  for (let b = 0; b < 256; b++) {
    const info = [];
    for (let i = 7; i >= 0; i--) info.push((b >> i) & 1);
    map.set(hammingEncode(info), b);
  }
  return map;
})();

/**
 * Radius-1 decode of one 12-bit word (the spec's convention).
 * @returns {{ ok: boolean, byte: number, corrected: number }}
 */
export function hammingDecode(word12) {
  const direct = CODEBOOK.get(word12 & 0xfff);
  if (direct !== undefined) return { ok: true, byte: direct, corrected: 0 };
  for (let p = 0; p < 12; p++) {
    const hit = CODEBOOK.get((word12 ^ (1 << (11 - p))) & 0xfff);
    if (hit !== undefined) return { ok: true, byte: hit, corrected: 1 };
  }
  return { ok: false, byte: 0, corrected: 0 };
}

/**
 * The dPMR scrambler sequence: x^9 + x^5 + 1, preset all-1s.
 * XOR with the interleaved stream (descramble = scramble).
 */
export function scramblerBits(length) {
  return lfsrSequence({ width: 9, taps: [5, 0], init: 0x1ff }, length);
}

/** XOR `bits` with the scrambler sequence (in place on a copy). */
export function descramble(bits) {
  const seq = scramblerBits(bits.length);
  return bits.map((b, i) => (b & 1) ^ seq[i]);
}

/**
 * Interleave map for a 12-row × `cols` matrix: write
 * column-wise, read row-wise. `encodeIndex(p)` is the input position sent
 * at TX position p; the decoder inverts it.
 */
export function interleaveMap(cols, rows = 12) {
  const map = new Array(cols * rows);
  for (let p = 0; p < map.length; p++) map[p] = (p % cols) * rows + Math.floor(p / cols);
  return map;
}

/** TCH 12×6 map (72 bits, table 7.3). */
export const TCH_MAP = Object.freeze(interleaveMap(6));
/** MI/HI 12×10 map (120 bits, table 7.4). */
export const MI_MAP = Object.freeze(interleaveMap(10));

/** Apply `out[p] = input[map[p]]`. */
export function applyMap(input, map) {
  return map.map(i => input[i]);
}

/** Invert `out[p] = input[map[p]]`. */
export function invertMap(bits, map) {
  const out = new Array(map.length);
  for (let p = 0; p < map.length; p++) out[map[p]] = bits[p];
  return out;
}

/**
 * Encode info bits for one frame field: append the CRC,
 * split into bytes, Hamming-encode each, interleave, scramble.
 * @returns {number[]} the on-air bits.
 */
export function encodeField(infoBits, { crc, map }) {
  const check = crc(infoBits);
  const width = crc === crc7 ? 7 : 8;
  const full = [...infoBits];
  for (let i = width - 1; i >= 0; i--) full.push((check >> i) & 1);
  const words = [];
  for (let i = 0; i < full.length; i += 8) {
    words.push(...codewordToBits(hammingEncode(full.slice(i, i + 8))));
  }
  return descramble(applyMap(words, map));
}

/**
 * Decode one frame field: descramble, de-interleave, Hamming-decode
 * (radius 1), split info/CRC, judge the CRC.
 * @returns {{ ok: boolean, info: number[], corrected: number, crcWidth: number }}
 */
export function decodeField(bits, { crc, crcWidth, map }) {
  const deint = invertMap(descramble([...bits]), map);
  const bytes = [];
  let corrected = 0;
  for (let i = 0; i < deint.length; i += 12) {
    const r = hammingDecode(bitsToCodeword(deint.slice(i, i + 12)));
    if (!r.ok) return { ok: false, info: [], corrected, crcWidth };
    corrected += r.corrected;
    for (let b = 7; b >= 0; b--) bytes.push((r.byte >> b) & 1);
  }
  const info = bytes.slice(0, bytes.length - crcWidth);
  const heard = bytes.slice(bytes.length - crcWidth);
  let want = crc(info);
  for (let i = 0; i < crcWidth; i++) {
    if (((want >> (crcWidth - 1 - i)) & 1) !== heard[i]) return { ok: false, info: [], corrected, crcWidth };
  }
  return { ok: true, info, corrected, crcWidth };
}

/** Decode an MI/HI/appended-data field (120 bits → 72 info + CRC-8). */
export function decodeMiField(bits120) {
  return decodeField(bits120, { crc: crc8, crcWidth: 8, map: MI_MAP });
}

/** Decode a CCH field (72 bits → 41 info + CRC-7). */
export function decodeCchField(bits72) {
  return decodeField(bits72, { crc: crc7, crcWidth: 7, map: TCH_MAP });
}

/**
 * Decode an END0/END1 half (36 bits → 17 info + CRC-7).
 * The half is NOT interleaved and NOT scrambled here: the caller
 * descrambles the whole 72-bit END span first.
 */
export function decodeEndHalf(bits36) {
  const bytes = [];
  let corrected = 0;
  for (let i = 0; i < 36; i += 12) {
    const r = hammingDecode(bitsToCodeword(bits36.slice(i, i + 12)));
    if (!r.ok) return { ok: false, info: [], corrected };
    corrected += r.corrected;
    for (let b = 7; b >= 0; b--) bytes.push((r.byte >> b) & 1);
  }
  const info = bytes.slice(0, 17);
  const heard = bytes.slice(17, 24);
  const want = crc7(info);
  for (let i = 0; i < 7; i++) {
    if (((want >> (6 - i)) & 1) !== heard[i]) return { ok: false, info: [], corrected };
  }
  return { ok: true, info, corrected };
}
