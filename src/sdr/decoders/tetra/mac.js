// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The SCH/HD and SCH/F chains (124/268 type-1 bits, (140,124)/(284,268) block
// code, 2/3 RCPC, (216,101)/(432,103) interleave) and MAC-RESOURCE
// (first 2 bits 00/01/10/11). The PDU maps follow EN 300 392-2
// V3.8.1 21.4.3 (tables 21.55, 21.57, 21.59, 21.87, 21.98) and the
// dissociation and fill-bit rules of 23.4.2.3 / 23.4.3.2–23.4.3.3.
// E1 (encryption mode ≠ 00) stops the parser: the address reads as null
// and the TM-SDU is never touched.
import { createViterbi } from '../fec/viterbi.js';
import {
  INTERLEAVERS,
  RCPC_K,
  RCPC_POLYS,
  depunctureRate,
  scramblingBits,
  tetraCheckFcs,
} from './codes.js';
import { deinterleaveSoft } from './interleave.js';
import { SLOT_MS } from './dqpsk.js';

const vit = createViterbi({ k: RCPC_K, polys: [...RCPC_POLYS] });

/** SCH/HD and SCH/F type-1 lengths. */
export const SCH_HD_INFO = 124;
export const SCH_F_INFO = 268;
/** MAC-RESOURCE reassembly cap in bits. */
export const MAC_REASSEMBLY_CAP = 2848;
/**
 * One multiframe in ms: 18 TDMA frames × 4 timeslots × 85/6 ms = 1,02 s
 * (EN 300 392-2 §4.5.2). The longest gap allowed between two fragments of
 * one TM-SDU: a longer one is a gap nothing reported.
 */
export const MULTIFRAME_MS = 18 * 4 * SLOT_MS;
/** Downlink null PDU size: dissociation stops when fewer bits remain (23.4.3.3 note 2). */
export const NULL_PDU_BITS = 16;

/** Address bits per MAC address type (table 21.55: null, SSI 24, event
 * label 10, USSI 24, SMI 24, SSI + event label 34, SSI + usage marker 30,
 * SMI + event label 34). */
export const MAC_ADDRESS_BITS = Object.freeze([0, 24, 10, 24, 24, 34, 30, 34]);

/**
 * The parts of a MAC address (table 21.55; 21.4.3.1 note 1: an event label
 * or usage marker assignment's address "comprises two parts (SSI or SMI and
 * event label or usage marker)", the SSI/SMI first). `ssi` for 001 SSI,
 * 011 USSI, 101 and 110 (their first 24 bits); `smi` for 100 and 111 (a
 * management address, never a called party); `eventLabel` (10) for 010,
 * 101, 111; `usageMarker` (6) for 110. Absent parts are null.
 */
export function macAddressParts(addrType, bits, at) {
  const parts = { ssi: null, smi: null, eventLabel: null, usageMarker: null };
  if (addrType === 1 || addrType === 3) parts.ssi = intOf(bits, at, 24);
  else if (addrType === 2) parts.eventLabel = intOf(bits, at, 10);
  else if (addrType === 4) parts.smi = intOf(bits, at, 24);
  else if (addrType === 5) { parts.ssi = intOf(bits, at, 24); parts.eventLabel = intOf(bits, at + 24, 10); }
  else if (addrType === 6) { parts.ssi = intOf(bits, at, 24); parts.usageMarker = intOf(bits, at + 24, 6); }
  else if (addrType === 7) { parts.smi = intOf(bits, at, 24); parts.eventLabel = intOf(bits, at + 24, 10); }
  return parts;
}

/** Length indication 111111: start of fragmentation (table 21.55). */
export const LI_FRAG_START = 0b111111;
/** Length indication 111110: second half slot stolen (STCH, table 21.55). */
export const LI_SECOND_HALF = 0b111110;

/**
 * MAC PDU length in bits for a length indication on π/4-DQPSK, where
 * Y2 = Z2 = 1 octet (table 21.98): values 000001…111010 are that many
 * octets (up to 010010 in Y2 units, beyond in Z2 units, both 1 octet).
 * 000000, 111011–111101 (111101 is a QAM length) are reserved → null;
 * 111110/111111 carry no length (the PDU runs to the block end) → null.
 */
export function macPduBits(lengthInd) {
  return lengthInd >= 1 && lengthInd <= 0b111010 ? lengthInd * 8 : null;
}

/**
 * Fill-bit deletion (23.4.3.2): drop trailing zeros and the 1 before them.
 * Returns the true content, or null when no 1 is found (corrupt fill).
 */
export function stripFill(bits) {
  let i = bits.length - 1;
  while (i >= 0 && (bits[i] & 1) === 0) i--;
  return i < 0 ? null : bits.slice(0, i);
}

/**
 * The length in bits of a channel allocation element at `at` (table
 * 21.87): allocation type 2, timeslot 4, up/downlink 2, CLCH 1, cell change
 * 1, carrier number 12, extended carrier numbering flag 1 (+ band 4, offset
 * 2, duplex 3, reverse 1), monitoring pattern 2 (+ frame-18 pattern 2 when
 * 00); up/downlink 00 (augmented) adds up/downlink-augmented 2, bandwidth
 * 3, modulation 3, max uplink QAM level or reserved 3, conforming status 3,
 * BS link imbalance 4, BS transmit power 5, napping status 2 (+ napping
 * information 11 when 01), reserved 4, conditional element A flag 1 (+16),
 * conditional element B flag 1 (+16), further augmentation flag 1.
 * Returns { length, discard, carrier } or null when the input ends inside
 * it. `discard` = the MS discards the allocation and the TM-SDU (notes 1,
 * 5, 15). `carrier` = the allocated carrier's elements (band etc. null
 * without extended numbering: the serving cell's apply).
 */
export function channelAllocation(bits, at) {
  let pos = at;
  const need = n => pos + n <= bits.length;
  const take = n => { const v = intOf(bits, pos, n); pos += n; return v; };
  if (!need(23)) return null;
  take(2); take(4);
  const upDown = take(2);
  take(1); take(1);
  const main = take(12);
  const carrier = { main, band: null, offset: null, duplex: null, reverse: null };
  if (take(1) === 1) {
    if (!need(10)) return null;
    carrier.band = take(4); carrier.offset = take(2); carrier.duplex = take(3); carrier.reverse = take(1);
  }
  if (!need(2)) return null;
  if (take(2) === 0) {
    if (!need(2)) return null;
    take(2);
  }
  let discard = false;
  if (upDown === 0) {
    if (!need(2 + 3 + 3 + 3 + 3 + 4 + 5 + 2)) return null;
    const augmented = take(2);
    if (augmented === 0) discard = true;
    take(3); take(3); take(3); take(3); take(4); take(5);
    const napping = take(2);
    if (napping === 0b01) {
      if (!need(11)) return null;
      take(11);
    }
    if (!need(4 + 1)) return null;
    take(4);
    if (take(1) === 1) { if (!need(16)) return null; take(16); }
    if (!need(1)) return null;
    if (take(1) === 1) { if (!need(16)) return null; take(16); }
    if (!need(1)) return null;
    if (take(1) === 1) discard = true;
  }
  return { length: pos - at, discard, carrier };
}

function descrambleSoft(soft4, e) {
  const p = scramblingBits(e, soft4.length);
  const out = new Int8Array(soft4.length);
  for (let i = 0; i < soft4.length; i++) out[i] = p[i] === 1 ? -soft4[i] : soft4[i];
  return out;
}

function intOf(bits, from, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | (bits[from + i] & 1);
  return v >>> 0;
}

/**
 * Decode one 216-bit SCH/HD block (soft, positive = bit 1) with scrambling
 * code `e` to its 124 type-1 bits. `ok` only when the FCS passes over the
 * Viterbi word (never trusted without it).
 */
export function decodeSchHdSoft(soft216, e) {
  if (!(soft216 instanceof Int8Array) || soft216.length !== 216 || !e) return { ok: false, info: null };
  const type3 = deinterleaveSoft(descrambleSoft(soft216, e), INTERLEAVERS.schHd);
  const soft = depunctureRate(type3, '2/3', 576);
  const type2 = vit.decode(soft);
  const fcsBlock = Uint8Array.from(type2.slice(0, 140), b => b & 1);
  if (!tetraCheckFcs(fcsBlock)) return { ok: false, info: null };
  return { ok: true, info: Uint8Array.from(type2.slice(0, 124), b => b & 1) };
}

/**
 * Decode one 432-bit SCH/F block (both halves, soft) with scrambling code
 * `e` to its 268 type-1 bits. Same `ok` contract as decodeSchHdSoft.
 */
export function decodeSchFSoft(soft432, e) {
  if (!(soft432 instanceof Int8Array) || soft432.length !== 432 || !e) return { ok: false, info: null };
  const type3 = deinterleaveSoft(descrambleSoft(soft432, e), INTERLEAVERS.schF);
  const soft = depunctureRate(type3, '2/3', 1152);
  const type2 = vit.decode(soft);
  const fcsBlock = Uint8Array.from(type2.slice(0, 284), b => b & 1);
  if (!tetraCheckFcs(fcsBlock)) return { ok: false, info: null };
  return { ok: true, info: Uint8Array.from(type2.slice(0, 268), b => b & 1) };
}

const counted = length => Object.freeze({ pdu: 'unknown', counted: true, length });

/**
 * Parse one downlink MAC PDU (π/4-DQPSK) at the start of `info`
 * (EN 300 392-2 V3.8.1 21.4.3). Every result
 * carries `length`, the bits the PDU takes in the MAC block (header, TM-SDU
 * and fill bits), so parseMacBlock can find the next associated PDU.
 * - 00 MAC-RESOURCE (table 21.55): type, fill bit, position of grant,
 *   encryption mode (2), random access flag, length indication (6),
 *   address type (3), address (MAC_ADDRESS_BITS), power control flag
 *   (+4), slot granting flag (+8, the basic element on π/4), channel
 *   allocation flag (+ table 21.87), TM-SDU. Address type 000 is the null
 *   PDU (16 bits, nothing follows). `fragStart` for length indication
 *   111111. E1 (encryption mode ≠ 00) stops after the length: address
 *   null, TM-SDU never touched, the length still skips it.
 * - 01 subtype 0 MAC-FRAG (table 21.57): type, subtype, fill bit, TM-SDU
 *   to the block end. 01 subtype 1 MAC-END (table 21.59): type, subtype,
 *   fill bit, position of grant, length indication, slot granting flag
 *   (+8), channel allocation flag (+ table 21.87), TM-SDU.
 * - 10 broadcast (table 21.64): `subtype` from the broadcast type
 *   (00 sysinfo, 01 accessDefine, 10 sysinfoDa); counted.
 * - 11 on SCH/F and SCH/HD: MAC-D-BLCK (table 21.38 note: MAC-U-SIGNAL is
 *   STCH-only, and STCH is blanked); counted, never parsed.
 * Fill bits are removed when the fill bit indication is 1 (23.4.3.2).
 * Never throws on array-likes and never reads past the input.
 */
export function parseMacPdu(info) {
  const bits = info instanceof Uint8Array ? info : Uint8Array.from(info ?? []);
  const rest = bits.length;
  if (rest < 2) return counted(rest);
  const type = (bits[0] << 1) | bits[1];
  if (type === 0b11) return Object.freeze({ pdu: 'dBlck', counted: true, length: rest });
  if (type === 0b10) {
    const sub = rest >= 4 ? intOf(bits, 2, 2) : null;
    const subtype = sub === 0 ? 'sysinfo' : sub === 1 ? 'accessDefine' : sub === 2 ? 'sysinfoDa' : 'reserved';
    return Object.freeze({ pdu: 'broadcast', subtype, counted: true, length: rest });
  }
  if (type === 0b01) {
    if (rest < 4) return counted(rest);
    const fillFlag = bits[3] & 1;
    if ((bits[2] & 1) === 0) {
      const raw = bits.slice(4);
      const data = fillFlag ? stripFill(raw) : raw;
      if (data === null) return counted(rest);
      return Object.freeze({ pdu: 'frag', end: false, fillFlag, data, length: rest });
    }
    if (rest < 13) return counted(rest);
    const grantPos = bits[4] & 1;
    const lengthInd = intOf(bits, 5, 6);
    const pduBits = macPduBits(lengthInd);
    if (pduBits === null) return counted(rest);
    const length = Math.min(pduBits, rest);
    let pos = 11;
    if (bits[pos++] & 1) pos += 8;
    if (pos >= length) return counted(length);
    if (bits[pos++] & 1) {
      const ca = channelAllocation(bits.subarray(0, length), pos);
      if (ca === null || ca.discard) return counted(length);
      pos += ca.length;
    }
    if (pos > length) return counted(length);
    const raw = bits.slice(pos, length);
    const data = fillFlag ? stripFill(raw) : raw;
    if (data === null) return counted(length);
    return Object.freeze({ pdu: 'frag', end: true, fillFlag, grantPos, lengthInd, data, length });
  }
  if (rest < 16) return counted(rest);
  const fillFlag = bits[2] & 1;
  const grantPos = bits[3] & 1;
  const encMode = intOf(bits, 4, 2);
  const raFlag = bits[6] & 1;
  const lengthInd = intOf(bits, 7, 6);
  const addrType = intOf(bits, 13, 3);
  if (addrType === 0) return Object.freeze({ pdu: 'null', length: NULL_PDU_BITS });
  const pduBits = lengthInd === LI_FRAG_START || lengthInd === LI_SECOND_HALF ? rest : macPduBits(lengthInd);
  if (pduBits === null) return counted(rest);
  const length = Math.min(pduBits, rest);
  const fragStart = lengthInd === LI_FRAG_START;
  const addrBits = MAC_ADDRESS_BITS[addrType];
  if (length < 16 + addrBits) return counted(length);
  // E1: the channel-allocation element is encrypted and the
  // address is encrypted when appropriate, so the address reads as null
  // and the TM-SDU (the whole upper-layer PDU) is never touched. The
  // header up to the length is clear (21.4.3.1), so `length` still holds.
  // `fragStart` is read off the clear length indication: an encrypted
  // fragmentation start makes its MAC-FRAG/MAC-END encrypted too (21.4.3.1:
  // the mode "shall apply to all fragments"), so the engine drops them.
  if (encMode !== 0) {
    return Object.freeze({
      pdu: 'resource', fillFlag, grantPos, encMode, raFlag, lengthInd, addrType,
      address: null, encrypted: true, stop: 'E1', fragStart, tmsdu: null, length,
    });
  }
  let address = 0;
  for (let i = 0; i < addrBits; i++) address = address * 2 + bits[16 + i];
  const parts = macAddressParts(addrType, bits, 16);
  let pos = 16 + addrBits;
  if (pos + 3 > length) return counted(length);
  const power = bits[pos++] & 1;
  if (power) pos += 4;
  if (pos >= length) return counted(length);
  const slotGrant = bits[pos++] & 1;
  if (slotGrant) pos += 8;
  if (pos >= length) return counted(length);
  const chanAlloc = bits[pos++] & 1;
  let allocated = null;
  if (chanAlloc) {
    const ca = channelAllocation(bits.subarray(0, length), pos);
    if (ca === null || ca.discard) return counted(length);
    allocated = Object.freeze(ca.carrier);
    pos += ca.length;
  }
  if (pos > length) return counted(length);
  const raw = bits.slice(pos, length);
  const tmsdu = fillFlag ? stripFill(raw) : raw;
  if (tmsdu === null) return counted(length);
  return Object.freeze({
    pdu: 'resource', fillFlag, grantPos, encMode, raFlag, lengthInd, addrType,
    address, ...parts, encrypted: false, power, slotGrant, chanAlloc, allocated, fragStart, tmsdu, length,
  });
}

/**
 * PDU dissociation (23.4.3.3): every MAC PDU of one MAC block in order. A
 * PDU's length indication (or the block end) places the next header; the
 * null PDU ends the block, and fewer than 16 remaining bits are discarded.
 * Never throws; at most one 'unknown' PDU, which ends the walk.
 */
export function parseMacBlock(info) {
  const bits = info instanceof Uint8Array ? info : Uint8Array.from(info ?? []);
  const out = [];
  let pos = 0;
  while (bits.length - pos >= NULL_PDU_BITS || (pos === 0 && bits.length > 0)) {
    const pdu = parseMacPdu(bits.subarray(pos));
    out.push(pdu);
    if (pdu.pdu === 'null' || pdu.pdu === 'unknown' || !(pdu.length > 0)) break;
    pos += pdu.length;
  }
  return out;
}

/**
 * Reassemble fragmented TM-SDUs on MCCH/FN18 up to the 2 848-bit
 * MAC-RESOURCE limit (23.4.3.1.x reconstruction):
 * `start(data, ctx)` on a MAC-RESOURCE with length indication 111111,
 * `push(data, end)` on MAC-FRAG (end false) and MAC-END (end true).
 * A FRAG/END with nothing started is an orphan (its start was missed or
 * encrypted): counted, never parsed as a whole TM-SDU. A new start drops a
 * pending one; `reset()` drops it too (the engine calls it on an encrypted
 * MAC-RESOURCE, a failed block FCS and a missed slot), counted
 * as dropped. `push` returns { done, bits, ctx }.
 *
 * `start` and `push` take the burst's `atMs`. A fragment arriving
 * more than `maxGapMs` (one multiframe) after the previous fragment of the
 * same TM-SDU drops what is pending (counted `expired` and dropped) and is
 * then an orphan: the clock can lose slots without reporting them. The gap
 * is measured fragment to fragment, never from the start, so a long
 * message spread over several multiframes still completes. A missing
 * `atMs` never expires anything.
 */
export function createReassembler({ capBits = MAC_REASSEMBLY_CAP, maxGapMs = MULTIFRAME_MS } = {}) {
  let pending = null;
  let pendingCtx = null;
  let lastMs = null;
  const counts = { started: 0, completed: 0, dropped: 0, orphans: 0, expired: 0 };
  const none = Object.freeze({ done: false, bits: null, ctx: null });
  const stale = atMs => Number.isFinite(atMs) && Number.isFinite(lastMs) && atMs - lastMs > maxGapMs;
  return {
    start(data, ctx = null, atMs = null) {
      if (pending !== null) counts.dropped++;
      const part = Array.from(data ?? [], b => b & 1);
      if (part.length > capBits) {
        pending = null;
        pendingCtx = null;
        counts.dropped++;
        return none;
      }
      pending = part;
      pendingCtx = ctx;
      lastMs = atMs;
      counts.started++;
      return none;
    },
    push(data, end, atMs = null) {
      if (pending !== null && stale(atMs)) {
        pending = null;
        pendingCtx = null;
        counts.expired++;
        counts.dropped++;
      }
      if (pending === null) {
        counts.orphans++;
        return none;
      }
      const part = Array.from(data ?? [], b => b & 1);
      if (pending.length + part.length > capBits) {
        pending = null;
        pendingCtx = null;
        counts.dropped++;
        return none;
      }
      pending = pending.concat(part);
      lastMs = atMs;
      if (end) {
        const bits = Uint8Array.from(pending);
        const ctx = pendingCtx;
        pending = null;
        pendingCtx = null;
        counts.completed++;
        return { done: true, bits, ctx };
      }
      return none;
    },
    reset() {
      if (pending !== null) counts.dropped++;
      pending = null;
      pendingCtx = null;
    },
    stats() { return { ...counts, pending: pending === null ? 0 : pending.length }; },
  };
}
