// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// Full Link Control (voice headers,
// terminators, embedded LC), Short LC in the CACH, and every privacy stop
// point: parsing stops at the indicator and returns only the clear header
// fields. No voice payload and no privacy fragment is ever read.
import { createBptc } from '../fec/bptc.js';
import { createRs } from '../fec/rs.js';
import { checksumMod, crcBits } from '../fec/crc.js';
import {
  HAMMING_13_9, HAMMING_15_11, HAMMING_16_11, HAMMING_17_12, bitsToInt,
} from './codes.js';

// ---- BPTC(196,96) ------------------------------------------------
// Info cells in message order: rows 0 … 8, columns 0 … 10, minus row 0's
// three reserved cells. Transmit position p = (181 · i) mod 196; i = 0 is
// the extra reserved bit R(3) and is never sent (-1).
const INFO_CELLS = (() => {
  const cells = [];
  for (let r = 0; r < 9; r++) for (let c = r === 0 ? 3 : 0; c <= 10; c++) cells.push(r * 15 + c);
  return cells;
})();
const TX_ORDER = (() => {
  // Transmit position of cell (r, c) is p = (181 · i) mod 196 with the
  // 1-based index i = r·15 + c + 1; p = 0 carries the reserved bit.
  const order = new Array(196).fill(-2);
  order[0] = -1;
  for (let cell = 0; cell < 195; cell++) order[(181 * (cell + 1)) % 196] = cell;
  return order;
})();
const BPTC = createBptc({ rows: 13, cols: 15, rowCode: HAMMING_15_11, colCode: HAMMING_13_9, infoCells: INFO_CELLS, order: TX_ORDER, rounds: 3 });

// ---- checks ---------------------------------------------------
const RS129 = createRs({ n: 12, k: 9, gfPoly: 0x11d, fcr: 1, prim: 1 });
const CRC_CCITT = crcBits({ width: 16, poly: 0x1021, init: 0x0000, xorOut: 0xffff });
const CRC_8 = crcBits({ width: 8, poly: 0x07, init: 0, xorOut: 0 });

/** RS(12,9) masks over the three parity octets (MSB of p2 first). */
const RS_MASKS = Object.freeze({ voiceLcHeader: 0x969696, terminator: 0x999999 });
/** CRC-CCITT masks over the checksum. */
export const CRC_MASKS = Object.freeze({ csbk: 0xa5a5, mbc: 0xaaaa, dataHeader: 0xcccc });

function octetsOf(info, from = 0, count = 12) {
  const out = new Uint8Array(count);
  for (let m = 0; m < count; m++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | (info[from + 8 * m + b] ?? 0);
    out[m] = v;
  }
  return out;
}

/**
 * The 196 BPTC transmit positions (burst bits 0…97 then 166…263) of a data
 * burst → { ok, info (Uint8Array 96, I(95) first), corrected }. The CRC or
 * RS that follows is the judge; `ok` alone never trusts a word.
 */
export function decodeBptc(tx196) {
  if (!tx196 || tx196.length !== 196) return { ok: false, info: null, corrected: 0 };
  const r = BPTC.decode(tx196);
  if (!r.ok) return { ok: false, info: null, corrected: 0 };
  return { ok: true, info: r.info, corrected: r.corrected };
}

/**
 * A Voice LC Header (dt 1) or Terminator with LC (dt 2): BPTC, unmasked
 * RS(12,9), then the nine LC octets. Accepts at most one corrected octet;
 * anything past that is detection only. Never throws.
 */
export function decodeVoiceLc(tx196, dt) {
  const b = decodeBptc(tx196);
  if (!b.ok) return { ok: false, octets9: null, corrected: 0 };
  const octets = octetsOf(b.info);
  const mask = dt === 1 ? RS_MASKS.voiceLcHeader : RS_MASKS.terminator;
  const word = Uint8Array.from(octets);
  word[9] ^= (mask >> 16) & 255;
  word[10] ^= (mask >> 8) & 255;
  word[11] ^= mask & 255;
  const r = RS129.decode(word);
  if (!r.ok || r.corrected > 1) return { ok: false, octets9: null, corrected: 0 };
  return { ok: true, octets9: word.slice(0, 9), corrected: r.corrected };
}

/**
 * A CSBK, MBC header or data header block: BPTC, then the CRC-CCITT over
 * the first 80 bits, XOR the caller's mask. Never throws.
 */
export function decodeCrcBlock(tx196, mask) {
  const b = decodeBptc(tx196);
  if (!b.ok) return { ok: false, octets12: null, corrected: 0 };
  const bits = Array.from(b.info.slice(0, 80));
  const sent = bitsToInt(b.info, 80, 16);
  if ((CRC_CCITT(bits, 0, 80) ^ mask) !== sent) return { ok: false, octets12: null, corrected: 0 };
  return { ok: true, octets12: octetsOf(b.info), corrected: b.corrected };
}

// ---- Full LC -----------------------------------------------------

/**
 * Parses nine Full-LC octets. Privacy stops: E2 (PF = 1) keeps
 * only the opcode; E6 (FID ≠ 0) keeps opcode and FID. E1 (Service Options
 * privacy) marks the call encrypted but the LC itself is clear and shown.
 * Returns a frozen object with exactly the shown fields, never throws.
 */
export function parseFullLc(octets9) {
  const o = Array.from(octets9 ?? []).map(v => v & 255);
  while (o.length < 9) o.push(0);
  const pf = (o[0] >> 7) & 1;
  const flco = o[0] & 0x3f;
  const fid = o[1];
  if (pf === 1) return Object.freeze({ pf: 1, flco, encrypted: true, stop: 'E2' });
  if (fid !== 0) return Object.freeze({ pf: 0, flco, fid, manufacturer: true, encrypted: false, stop: 'E6' });
  const so = o[2];
  const dst = (o[3] << 16) | (o[4] << 8) | o[5];
  const src = (o[6] << 16) | (o[7] << 8) | o[8];
  const common = {
    pf: 0, flco, fid: 0, encrypted: (so & 0x40) !== 0,
    emergency: (so & 0x80) !== 0, broadcast: (so & 0x08) !== 0, ovcm: (so & 0x04) !== 0, priority: so & 0x03,
  };
  if (flco === 0) return Object.freeze({ ...common, kind: 'groupCall', group: true, dst, src });
  if (flco === 3) return Object.freeze({ ...common, kind: 'unitCall', group: false, dst, src });
  if (flco >= 4 && flco <= 8) return Object.freeze({ ...common, kind: 'counted', countedLc: flco });
  return Object.freeze({ ...common, kind: 'unknown', unknownFlco: flco });
}

// ---- embedded LC --------------------------------------------------

/**
 * Four 32-bit fragments (bursts B, C, D, E; LCSS 01, 11, 11, 10) → the
 * nine LC octets. Each matrix row is Hamming(16,11,4) (a detected 2-error
 * row fails the fragment); every column parity must hold; then the 5-bit
 * checksum. ok is false unless all three pass. Never throws.
 */
export function decodeEmbeddedLc(fragments) {
  try {
    if (!Array.isArray(fragments) || fragments.length !== 4) return { ok: false, octets9: null };
    const tx = [];
    for (const f of fragments) {
      if (!f || f.length !== 32) return { ok: false, octets9: null };
      for (let i = 0; i < 32; i++) tx.push(f[i] ? 1 : 0);
    }
    // Deinterleave: column by column, top to bottom (8 rows × 16 columns).
    const m = Array.from({ length: 8 }, () => new Array(16).fill(0));
    for (let c = 0; c < 16; c++) for (let r = 0; r < 8; r++) m[r][c] = tx[c * 8 + r];
    for (let r = 0; r < 7; r++) {
      let w = 0;
      for (let c = 0; c < 16; c++) w = (w << 1) | m[r][c];
      const d = HAMMING_16_11.decode(w);
      if (!d.ok) return { ok: false, octets9: null };
      for (let c = 0; c < 16; c++) m[r][c] = (d.word >> (15 - c)) & 1;
    }
    for (let c = 0; c < 16; c++) {
      let p = 0;
      for (let r = 0; r < 8; r++) p ^= m[r][c];
      if (p !== 0) return { ok: false, octets9: null };
    }
    const lcBits = [...m[0].slice(0, 11), ...m[1].slice(0, 11)];
    const csBits = [];
    for (let r = 2; r < 7; r++) {
      lcBits.push(...m[r].slice(0, 10));
      csBits.push(m[r][10]);
    }
    const octets = octetsOf(lcBits, 0, 9);
    let cs = 0;
    for (let i = 0; i < 5; i++) cs = (cs << 1) | csBits[i];
    if (checksumMod(octets, 31) !== cs) return { ok: false, octets9: null };
    return { ok: true, octets9: octets };
  } catch {
    return { ok: false, octets9: null };
  }
}

// ---- Short LC in the CACH -------------------------------------

/**
 * Four 17-bit CACH payloads (P(16)…P(0) each, LCSS 01, 11, 11, 10) → the
 * 28-bit Short LC. Rows are Hamming(17,12,3); the fourth row is even
 * column parity; then the CRC-8. Never throws.
 */
export function decodeShortLc(payloads) {
  try {
    if (!Array.isArray(payloads) || payloads.length !== 4) return { ok: false, slco: 0, data24: 0 };
    const tx = [];
    for (const p of payloads) {
      if (p === null || p === undefined) return { ok: false, slco: 0, data24: 0 };
      const bits = typeof p === 'number' ? intBits(p, 17) : Array.from(p).map(v => (v ? 1 : 0));
      if (bits.length !== 17) return { ok: false, slco: 0, data24: 0 };
      tx.push(...bits);
    }
    // Deinterleave: column by column (4 rows × 17 columns).
    const m = Array.from({ length: 4 }, () => new Array(17).fill(0));
    for (let c = 0; c < 17; c++) for (let r = 0; r < 4; r++) m[r][c] = tx[c * 4 + r];
    const info = [];
    for (let r = 0; r < 3; r++) {
      let w = 0;
      for (let c = 0; c < 17; c++) w = (w << 1) | m[r][c];
      const d = HAMMING_17_12.decode(w);
      if (!d.ok) return { ok: false, slco: 0, data24: 0 };
      for (let c = 0; c < 12; c++) info.push((d.word >> (16 - c)) & 1);
    }
    for (let c = 0; c < 17; c++) if ((m[0][c] ^ m[1][c] ^ m[2][c] ^ m[3][c]) !== 0) return { ok: false, slco: 0, data24: 0 };
    if (CRC_8(info.slice(0, 28), 0, 28) !== bitsToInt(info, 28, 8)) return { ok: false, slco: 0, data24: 0 };
    return { ok: true, slco: bitsToInt(info, 0, 4), data24: bitsToInt(info, 4, 24) };
  } catch {
    return { ok: false, slco: 0, data24: 0 };
  }
}

function intBits(v, n) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = (v >> (n - 1 - i)) & 1;
  return out;
}

/** MODEL names, table 6.5. */
const MODEL_NAMES = Object.freeze(['tiny', 'small', 'large', 'huge']);
/** C_SYScode widths per MODEL: [NET bits, SITE bits]. */
const SYS_WIDTHS = Object.freeze([[9, 3], [7, 5], [4, 8], [2, 10]]);

/** A C_SYScode split; PAR is shown raw by the caller. */
export function splitNetSite(model, netSite) {
  const siteBits = SYS_WIDTHS[model][1];
  return { model, net: netSite >> siteBits, site: netSite & ((1 << siteBits) - 1) };
}

/**
 * A decoded Short LC → the system/activity row fields. The
 * Activity Update hashes derive from an ID and are never shown. Never throws.
 */
export function parseShortLc({ slco, data24 }) {
  if (slco === 0) return Object.freeze({ slco, kind: 'null' });
  if (slco === 1) {
    return Object.freeze({
      slco, kind: 'activity',
      ts1: (data24 >> 20) & 15, ts2: (data24 >> 16) & 15,
    });
  }
  if (slco === 2 || slco === 3) {
    const model = (data24 >> 22) & 3;
    const { net, site } = splitNetSite(model, (data24 >> 10) & 0xfff);
    return Object.freeze({
      slco, kind: 'system', tier3Control: slco === 2,
      model: MODEL_NAMES[model], net, site, counter: data24 & 0x1ff,
    });
  }
  return Object.freeze({ slco, kind: 'reserved' });
}



