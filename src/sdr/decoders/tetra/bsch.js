// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The BSCH chain (60 type-1 bits, (76,60) block code, 2/3 RCPC, (120,11)
// interleave) and the SYNC PDU with D-MLE-SYNC. The 120 scrambled
// synchronisation bits of an SB become the TN/FN/MN counters that seed the
// slot clock plus the MCC/MNC/colour code for the cell row and the
// scrambling code of every other channel (figure 23.5).
import { createViterbi } from '../fec/viterbi.js';
import {
  BSCH_E,
  INTERLEAVERS,
  RCPC_K,
  RCPC_POLYS,
  deinterleave,
  depunctureRate,
  scramblingBits,
  tetraCheckFcs,
} from './codes.js';
import { deinterleaveSoft } from './interleave.js';

const vit = createViterbi({ k: RCPC_K, polys: [...RCPC_POLYS] });

/**
 * The 30-bit extended colour code for descrambling, e(1) first.
 * EN 300 392-2 V3.8.1 figure 23.5 (p. 810): e(1..10) = MCC, e(11..24) =
 * MNC, e(25..30) = colour code, each MSB first. BSCH uses the all-zero
 * code; colour code 000000 is "pre-defined scrambling", meaning all 30 bits
 * are zero (table 21.76 note 1), whatever the MCC/MNC.
 */
export function extendedColourCode({ mcc, mnc, colour }) {
  const e = new Uint8Array(30);
  if ((colour & 0x3f) === 0) return e;
  const put = (value, bits, at) => {
    for (let i = 0; i < bits; i++) e[at + i] = (value >> (bits - 1 - i)) & 1;
  };
  put(mcc & 0x3ff, 10, 0);
  put(mnc & 0x3fff, 14, 10);
  put(colour & 0x3f, 6, 24);
  return e;
}

/** Descramble K type-4 bits with the sequence of `e` (same bits descramble). */
export function descramble(bits4, e) {
  const p = scramblingBits(e, bits4.length);
  const out = new Uint8Array(bits4.length);
  for (let i = 0; i < out.length; i++) out[i] = (bits4[i] & 1) ^ p[i];
  return out;
}

/**
 * Decode one 120-bit SB block-1 (hard bits) to its 60 SYNC type-1 bits.
 * @returns {{ ok: boolean, info: Uint8Array|null }} `ok` only when the FCS
 *   passes over the Viterbi word (never trusted without it).
 */
export function decodeBschBlock(sb120) {
  if (!(sb120 instanceof Uint8Array) || sb120.length !== 120) return { ok: false, info: null };
  const type4 = descramble(sb120, BSCH_E);
  const type3 = deinterleave(type4, INTERLEAVERS.bsch);
  const soft = depunctureRate(Int8Array.from(type3, b => (b === 1 ? 100 : -100)), '2/3', 320);
  const type2 = vit.decode(soft);
  const info = type2.slice(0, 60);
  const fcsBlock = Uint8Array.from(type2.slice(0, 76), b => b & 1);
  if (!tetraCheckFcs(fcsBlock)) return { ok: false, info: null };
  return { ok: true, info: Uint8Array.from(info, b => b & 1) };
}

/** Soft-input variant (Int8Array, positive = bit 1), same contract. */
export function decodeBschSoft(soft120) {
  if (!(soft120 instanceof Int8Array) || soft120.length !== 120) return { ok: false, info: null };
  const p = scramblingBits(BSCH_E, 120);
  const type4 = new Int8Array(120);
  for (let i = 0; i < 120; i++) type4[i] = p[i] === 1 ? -soft120[i] : soft120[i];
  const type3 = deinterleaveSoft(type4, INTERLEAVERS.bsch);
  const soft = depunctureRate(type3, '2/3', 320);
  const type2 = vit.decode(soft);
  const fcsBlock = Uint8Array.from(type2.slice(0, 76), b => b & 1);
  if (!tetraCheckFcs(fcsBlock)) return { ok: false, info: null };
  return { ok: true, info: Uint8Array.from(type2.slice(0, 60), b => b & 1) };
}

function intOf(bits, from, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | bits[from + i];
  return v >>> 0;
}

/**
 * Parse 60 SYNC type-1 bits. Field positions are table
 * 21.76 (checked against EN 300 392-2 V3.8.1 p. 707–708) with
 * D-MLE-SYNC table 18.17: system code (4), colour code (6), TN (2), FN (5), MN (6),
 * sharing (2), TS-reserved (3), DTX (1), frame-18 extension (1), reserved
 * (1), then D-MLE-SYNC (29: MCC 10, MNC 14, neighbour-broadcast 2,
 * cell-load-CA 2, late-entry 1).
 */
export function parseSync(info60) {
  if (!(info60 instanceof Uint8Array) || info60.length !== 60) throw new Error('tetra bsch: SYNC needs 60 bits');
  const tn = intOf(info60, 10, 2) + 1;
  const fn = intOf(info60, 12, 5);
  const mn = intOf(info60, 17, 6);
  return Object.freeze({
    systemCode: intOf(info60, 0, 4),
    colourCode: intOf(info60, 4, 6),
    tn,
    fn,
    mn,
    sharingMode: intOf(info60, 23, 2),
    tsReserved: intOf(info60, 25, 3),
    dtx: info60[28],
    frame18Ext: info60[29],
    mleSync: Object.freeze({
      mcc: intOf(info60, 31, 10),
      mnc: intOf(info60, 41, 14),
      neighbourBroadcast: intOf(info60, 55, 2),
      cellLoad: intOf(info60, 57, 2),
      lateEntry: info60[59],
    }),
  });
}

/**
 * Whether a parsed SYNC names a V+D cell with legal counters (table 21.76):
 * system code 0xxx (1xxx is reserved or direct mode), frame 1–18,
 * multiframe 1–60 (0 and the others are reserved). A block with a passing
 * FCS but reserved counters is never used to seed the slot clock.
 */
export function isVdSync(sync) {
  return (sync.systemCode & 0b1000) === 0
    && sync.fn >= 1 && sync.fn <= 18
    && sync.mn >= 1 && sync.mn <= 60;
}

/**
 * Decode and parse an SB's block-1: { ok, sync } with the parsed SYNC, or
 * { ok: false, sync: null } when the Viterbi word or the FCS fails, or the
 * SYNC is not a V+D SYNC with legal counters (isVdSync).
 */
export function decodeBsch(sb120) {
  const { ok, info } = decodeBschBlock(sb120);
  if (!ok) return { ok: false, sync: null };
  const sync = parseSync(info);
  return isVdSync(sync) ? { ok: true, sync } : { ok: false, sync: null };
}

/** Soft-input variant of decodeBsch. */
export function decodeBschSoftParsed(soft120) {
  const { ok, info } = decodeBschSoft(soft120);
  if (!ok) return { ok: false, sync: null };
  const sync = parseSync(info);
  return isVdSync(sync) ? { ok: true, sync } : { ok: false, sync: null };
}
