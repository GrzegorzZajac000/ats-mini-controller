// Ported from dbdexter-dev/meteor_decode (MIT licence) correlator/correlator.c, correlator/correlator.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript on Int8 soft values (hard decisions taken on the fly, the 64-bit window as two 32-bit words); the coded ASM is computed here from CCSDS 131.0-B (K = 7, G1 0x79 then G2 0x5B, from state 0) instead of the port's encoder; eight ambiguities (four quarter turns, with and without an I/Q swap) instead of four, so the symbol mapping and the G2 inversion need not be known; a derotate() over soft pairs; at() and search() split out of correlate().
//
// The `meteor` frame decoder's sync search:
// where in the soft stream a CADU's coded ASM starts, and which of the
// QPSK ambiguities the carrier loop locked to. Offsets are in soft VALUES
// (one I or Q each), so an OQPSK stream paired half a symbol off is found at
// an odd offset.

/** From the port (correlator.h CORR_THR): above this many matching bits of 64, offset 0 is taken at once. */
export const CORR_THR = 42;
/** The CADU attached sync marker (CCSDS 131.0-B §9; cadu.h SYNCWORD). */
export const SYNCWORD = 0x1acffc1d;
/** Four quarter turns, then the same after an I/Q swap. */
export const HYPOTHESES = 8;

// Hypothesis h maps a received pair (x, y) to the coded pair (a, b):
// a = SA[h]·(FA[h] ? y : x), b = SB[h]·(FB[h] ? y : x).
const FA = [0, 1, 0, 1, 1, 0, 1, 0];
const SA = [1, 1, -1, -1, 1, 1, -1, -1];
const FB = [1, 0, 1, 0, 0, 1, 0, 1];
const SB = [1, -1, -1, 1, 1, -1, -1, 1];

const parity = v => {
  let x = v ^ (v >>> 4);
  x ^= x >>> 2;
  x ^= x >>> 1;
  return x & 1;
};

/** The 64 coded bits of a 32-bit word, K = 7, G1 = 0x79 then G2 = 0x5B, from state 0 (own, CCSDS 131.0-B §3). */
export function encodeWord(word) {
  const bits = new Uint8Array(64);
  let w = 0;
  for (let i = 0; i < 32; i++) {
    w = (((word >>> (31 - i)) & 1) << 6) | (w >> 1);
    bits[2 * i] = parity(w & 0x79);
    bits[2 * i + 1] = parity(w & 0x5b);
  }
  return bits;
}

const popcount = v => {
  let x = v - ((v >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
};

/**
 * @returns {{ at(soft: Int8Array, offset: number): { hypothesis: number, corr: number },
 *   search(soft: Int8Array, from: number, to: number): { offset: number, hypothesis: number, corr: number },
 *   derotate(src: Int8Array, from: number, n: number, hypothesis: number, out: Int8Array, outAt?: number): void }}
 * `corr` is the number of the 64 coded ASM bits that match (hard decision:
 * a positive value is a 1).
 */
export function createCorrelator(syncword = SYNCWORD) {
  const coded = encodeWord(syncword);
  // The received hard pattern each hypothesis expects, as two 32-bit words.
  const hi = new Uint32Array(HYPOTHESES);
  const lo = new Uint32Array(HYPOTHESES);
  for (let h = 0; h < HYPOTHESES; h++) {
    const rx = new Uint8Array(64);
    for (let k = 0; k < 32; k++) {
      rx[2 * k + FA[h]] = coded[2 * k] ^ (SA[h] < 0 ? 1 : 0);
      rx[2 * k + FB[h]] = coded[2 * k + 1] ^ (SB[h] < 0 ? 1 : 0);
    }
    let a = 0;
    let b = 0;
    for (let i = 0; i < 32; i++) {
      a = ((a << 1) | rx[i]) >>> 0;
      b = ((b << 1) | rx[32 + i]) >>> 0;
    }
    hi[h] = a;
    lo[h] = b;
  }

  function best(wh, wl) {
    let bh = 0;
    let bc = -1;
    for (let h = 0; h < HYPOTHESES; h++) {
      const c = 64 - popcount((wh ^ hi[h]) >>> 0) - popcount((wl ^ lo[h]) >>> 0);
      if (c > bc) {
        bc = c;
        bh = h;
      }
    }
    return { hypothesis: bh, corr: bc };
  }

  function at(soft, offset) {
    let wh = 0;
    let wl = 0;
    for (let i = 0; i < 32; i++) {
      wh = ((wh << 1) | (soft[offset + i] > 0 ? 1 : 0)) >>> 0;
      wl = ((wl << 1) | (soft[offset + 32 + i] > 0 ? 1 : 0)) >>> 0;
    }
    return best(wh, wl);
  }

  /** The best offset in [from, to] (first one on a tie; the window must fit in `soft`). */
  function search(soft, from, to) {
    const last = Math.min(to, soft.length - 64);
    let wh = 0;
    let wl = 0;
    for (let i = 0; i < 64; i++) {
      wh = ((wh << 1) | (wl >>> 31)) >>> 0;
      wl = ((wl << 1) | (soft[from + i] > 0 ? 1 : 0)) >>> 0;
    }
    let bestOffset = from;
    let bestH = 0;
    let bestCorr = -1;
    for (let o = from; o <= last; o++) {
      for (let h = 0; h < HYPOTHESES; h++) {
        const c = 64 - popcount((wh ^ hi[h]) >>> 0) - popcount((wl ^ lo[h]) >>> 0);
        if (c > bestCorr) {
          bestCorr = c;
          bestOffset = o;
          bestH = h;
        }
      }
      // Advance the window by one value.
      wh = ((wh << 1) | (wl >>> 31)) >>> 0;
      wl = ((wl << 1) | (soft[o + 64] > 0 ? 1 : 0)) >>> 0;
    }
    return { offset: bestOffset, hypothesis: bestH, corr: bestCorr };
  }

  function derotate(src, from, n, h, out, outAt = 0) {
    const fa = FA[h];
    const fb = FB[h];
    const sa = SA[h];
    const sb = SB[h];
    for (let k = 0; k + 1 < n; k += 2) {
      const x = src[from + k];
      const y = src[from + k + 1];
      const a = sa * (fa ? y : x);
      const b = sb * (fb ? y : x);
      out[outAt + k] = a < -127 ? -127 : a;
      out[outAt + k + 1] = b < -127 ? -127 : b;
    }
  }

  return { at, search, derotate };
}
