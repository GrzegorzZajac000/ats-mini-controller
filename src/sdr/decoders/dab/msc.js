// Ported from williamyang98/DAB-Radio (MIT licence) src/dab/msc/msc_decoder.cpp, src/dab/msc/msc_decoder.h, src/dab/msc/cif_deinterleaver.cpp, src/dab/msc/cif_deinterleaver.h.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS, mode I only; the Viterbi decoder replaced by the app's own fec/viterbi.js (the depunctured soft bits as one Int8Array, the tail decided as terminated); the de-interleaver's 16 CIFs as one Int8Array ring; the EEP and UEP tables read from dab/tables.js; the energy dispersal sequence computed once per sub-channel; a plan helper (sizes, puncturing profile) and the OFDM symbol ranges a sub-channel needs, so only those symbols are demodulated; logging dropped.
// ETSI EN 300 401: §12 time interleaving (16 CIFs, Table 21's delays), §11.3
// the sub-channel's convolutional code and puncturing (§11.3.1 UEP, §11.3.2
// EEP), §10 energy dispersal (x^9 + x^5 + 1, all ones), §13 the CIF
// (864 CUs of 64 bits; the MSC is data symbols 3…74, 4 CIFs a frame).

import { createViterbi } from '../fec/viterbi.js';
import { DAB_MODE_I, PUNCTURE_COUNTS, PUNCTURE_TAIL_COUNTS, UEP_TABLE, eepDescriptor } from './tables.js';

const CU_BITS = 64;
const DELAY = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
const DEPTH = 16;
const TAIL_STEPS = 6;

/** The energy dispersal sequence as bytes, MSB first (the scrambler with its sync word all ones). */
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
 * A sub-channel's plan (`sc` as fig.js gives it: { start, long, uepIndex,
 * option, level, size }): `{ startBit, bits, profile: [[blocks, PI]…],
 * outBytes }`, or null when the tables do not cover it.
 */
export function subchannelPlan(sc) {
  if (!sc || !Number.isInteger(sc.start)) return null;
  let profile;
  let size;
  if (!sc.long) {
    const row = UEP_TABLE[sc.uepIndex];
    if (!row) return null;
    size = row[0];
    profile = [[row[3], row[7]], [row[4], row[8]], [row[5], row[9]], [row[6], row[10]]].filter(([l]) => l > 0);
  } else {
    const d = eepDescriptor(sc.option, sc.level, sc.size);
    if (!d || !(sc.size > 0) || sc.size % d.cuPerN !== 0) return null;
    size = sc.size;
    const n = size / d.cuPerN;
    profile = d.l.map(([m, b], i) => [m * n + b, d.pi[i]]).filter(([l]) => l > 0);
  }
  if (sc.start + size > 864) return null;
  const blocks = profile.reduce((s, [l]) => s + l, 0);
  return Object.freeze({ startBit: sc.start * CU_BITS, bits: size * CU_BITS, profile: Object.freeze(profile), outBytes: (blocks * 32) / 8 });
}

/**
 * The data symbols (0 = the first after the PRS) to demodulate for the FIC
 * and this sub-channel in each of the frame's 4 CIFs, as [from, to) ranges.
 */
export function symbolRanges(sc) {
  const plan = subchannelPlan(sc);
  const ranges = [[0, DAB_MODE_I.ficSymbols]];
  if (!plan) return ranges;
  for (let c = 0; c < DAB_MODE_I.cifs; c++) {
    const a = DAB_MODE_I.ficBits + c * DAB_MODE_I.cifBits + plan.startBit;
    const b = a + plan.bits - 1;
    ranges.push([Math.floor(a / DAB_MODE_I.symbolBits), Math.floor(b / DAB_MODE_I.symbolBits) + 1]);
  }
  return ranges;
}

/**
 * The MSC decoder of one sub-channel. pushCif(soft) takes the sub-channel's
 * soft bits of one CIF (Int8Array, size·64, positive = 1; copied) and
 * returns the logical frame 15 CIFs back (a reused Uint8Array, valid until
 * the next call), or null while the de-interleaver fills.
 */
export function createMsc(sc) {
  const plan = subchannelPlan(sc);
  if (!plan) throw new Error('dab msc: sub-channel not covered');
  const { bits, profile, outBytes } = plan;
  const ring = new Int8Array(bits * DEPTH);
  let newest = -1;
  let stored = 0;
  const frame = new Int8Array(bits);
  const outBits = outBytes * 8;
  const steps = outBits + TAIL_STEPS;
  const depunctured = new Int8Array(steps * 4);
  const out = new Uint8Array(outBytes);
  const prbs = scramblerBytes(outBytes);
  const viterbi = createViterbi({ k: 7, polys: [0o133, 0o171, 0o145, 0o133] });
  // The source frame of bit i: (newest − 15 + DELAY[i mod 16]) mod 16, as a row offset per i mod 16.
  const rowOf = new Int32Array(DEPTH);

  /** PI_x in reverse: `count` of every 4 bits from `frame` at `i`, zeros (no information) elsewhere. */
  function depuncture(counts8, groupSteps, i, o) {
    for (let s = 0; s < groupSteps; s++) {
      const c = counts8[s & 7];
      depunctured[o] = c > 0 ? frame[i] : 0;
      depunctured[o + 1] = c > 1 ? frame[i + 1] : 0;
      depunctured[o + 2] = c > 2 ? frame[i + 2] : 0;
      depunctured[o + 3] = c > 3 ? frame[i + 3] : 0;
      i += c;
      o += 4;
    }
    return [i, o];
  }

  return {
    get plan() {
      return plan;
    },
    pushCif(soft) {
      if (!soft || soft.length < bits) return null;
      newest = (newest + 1) % DEPTH;
      ring.set(soft.subarray(0, bits), newest * bits);
      if (stored < DEPTH) stored += 1;
      if (stored < DEPTH) return null;

      // §12: bit i of the logical frame 15 CIFs back sits in the CIF DELAY[i mod 16] after it.
      for (let m = 0; m < DEPTH; m++) rowOf[m] = (((newest - (DEPTH - 1) + DELAY[m]) % DEPTH + DEPTH) % DEPTH) * bits;
      for (let i = 0; i < bits; i++) frame[i] = ring[rowOf[i & 15] + i];

      // §11.3: the blocks under their PI, then the tail under PI_X.
      let i = 0;
      let o = 0;
      for (const [blocks, pi] of profile) [i, o] = depuncture(PUNCTURE_COUNTS[pi - 1], blocks * 32, i, o);
      depuncture(PUNCTURE_TAIL_COUNTS, TAIL_STEPS, i, o);
      const decoded = viterbi.decode(depunctured);
      out.fill(0);
      for (let b = 0; b < outBits; b++) out[b >> 3] |= decoded[b] << (7 - (b & 7));
      // §10: the energy dispersal undone.
      for (let b = 0; b < outBytes; b++) out[b] ^= prbs[b];
      return out;
    },
    reset() {
      newest = -1;
      stored = 0;
    },
  };
}
