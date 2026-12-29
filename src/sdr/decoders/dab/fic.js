// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/fic/fic_decoder.cpp, src/dab/fic/fic_decoder.h, src/dab/algorithms/additive_scrambler.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS, mode I only; the Viterbi call replaced by the app's own fec/viterbi.js (soft bits as the depunctured Int8Array, the tail decided as terminated); the CRC by the app's own dab/crc.js; the scrambler's sequence computed once per FIB group; good and bad FIBs counted.
// ETSI EN 300 401 §11.2: each CIF's 2304 FIC bits are 21 blocks of 128
// under PI_16, 3 under PI_15 and the 24-bit tail under PI_X, of the rate
// 1/4 mother code (§11.1.1); 768 + 6 bits decoded; §10 energy dispersal
// (x^9 + x^5 + 1, all ones) undone; three FIBs of 30 bytes + CRC-16 (§5.2.1).

import { createViterbi } from '../fec/viterbi.js';
import { crc16Ok } from './crc.js';
import { DAB_MODE_I, PUNCTURE_COUNTS, PUNCTURE_TAIL_COUNTS } from './tables.js';

const TAIL_BITS = 6;
const DECODED_BITS = 768;
const STEPS = DECODED_BITS + TAIL_BITS;
const FIB_BYTES = 32;

/** The energy dispersal sequence as bytes, MSB first (AdditiveScrambler, sync word all ones). */
function scramblerBytes(n) {
  const out = new Uint8Array(n);
  let reg = 0x1ff;
  for (let i = 0; i < n; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) {
      const v = ((reg >> 8) ^ (reg >> 4)) & 1;
      b |= v << (7 - k);
      reg = ((reg << 1) | v) & 0x1ff;
    }
    out[i] = b;
  }
  return out;
}

/**
 * The FIC decoder. `onFib(bytes, index)` gets each CRC-good FIB's 30 data
 * bytes (a reused view, valid during the call); index 0..11 in the frame.
 */
export function createFic({ onFib } = {}) {
  const viterbi = createViterbi({ k: 7, polys: [0o133, 0o171, 0o145, 0o133] });
  const soft = new Int8Array(STEPS * 4);
  const bytes = new Uint8Array(DECODED_BITS / 8);
  const prbs = scramblerBytes(DECODED_BITS / 8);
  const counts = { fibOk: 0, fibBad: 0 };

  /** PI_x applied in reverse: `count` of every 4 bits from `src` at `at`, zeros (no information) elsewhere. */
  function depuncture(src, at, counts8, blocks, steps, out, outAt) {
    let i = at;
    let o = outAt;
    for (let s = 0; s < steps * blocks; s++) {
      const c = counts8[s % counts8.length];
      for (let j = 0; j < 4; j++) out[o + j] = j < c ? src[i + j] : 0;
      i += c;
      o += 4;
    }
    return [i, o];
  }

  /** One CIF's 2304 soft FIC bits (Int8Array, positive = 1) → its three FIBs. */
  function decodeGroup(src, at, groupIndex) {
    let [i, o] = depuncture(src, at, PUNCTURE_COUNTS[15], 21, 32, soft, 0);
    [i, o] = depuncture(src, i, PUNCTURE_COUNTS[14], 3, 32, soft, o);
    depuncture(src, i, PUNCTURE_TAIL_COUNTS, 1, TAIL_BITS, soft, o);
    const bits = viterbi.decode(soft);
    bytes.fill(0);
    for (let b = 0; b < DECODED_BITS; b++) bytes[b >> 3] |= bits[b] << (7 - (b & 7));
    for (let b = 0; b < bytes.length; b++) bytes[b] ^= prbs[b];
    for (let f = 0; f < DAB_MODE_I.fibsPerCif; f++) {
      const from = f * FIB_BYTES;
      if (crc16Ok(bytes, from, from + FIB_BYTES)) {
        counts.fibOk += 1;
        onFib?.(bytes.subarray(from, from + FIB_BYTES - 2), groupIndex * DAB_MODE_I.fibsPerCif + f);
      } else {
        counts.fibBad += 1;
      }
    }
  }

  return {
    /** A frame's soft bits (ofdm.js's `soft`; the FIC is its first 9216). */
    decodeFrame(frameSoft) {
      for (let g = 0; g < DAB_MODE_I.cifs; g++) decodeGroup(frameSoft, g * DAB_MODE_I.fibGroupBits, g);
    },
    stats() {
      return { ...counts };
    },
    reset() {
      counts.fibOk = 0;
      counts.fibBad = 0;
    },
  };
}
