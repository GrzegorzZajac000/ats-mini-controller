// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The layer-2 field parsers: MI/HI message headers (common 72-bit prefix),
// the 41-bit CCH with its slow-data framing, and the 17-bit END. IDs are
// 24-bit numbers only (IDs are personal data): shown live,
// never looked up. TCH voice/data and appended-data user octets never reach
// this file (blanked by position in phy.js).
import { bitsToInt } from './codes.js';

/**
 * Parse the common 72-bit traffic-header prefix:
 * MT(4) + Called(24) + Calling(24) + M(3) + V(2) + F(2) + EP(1) + PM(1) + MI(11).
 */
export function parseMi(info72) {
  return {
    mt: bitsToInt(info72, 0, 4),
    called: bitsToInt(info72, 4, 28),
    calling: bitsToInt(info72, 28, 52),
    mode: bitsToInt(info72, 52, 55),
    version: bitsToInt(info72, 55, 57),
    format: bitsToInt(info72, 57, 59),
    ep: info72[59] & 1,
    pm: info72[60] & 1,
    mi: info72.slice(61, 72),
  };
}

/**
 * Parse the 72-bit packet-data header HI: HT(4) + Called(24) +
 * Own(24) + M(3) + V(2) + F(2) + EP(1) + PM(1) + MI(11). Type 3 reassembly
 * itself is not decoded yet.
 */
export function parseHi(info72) {
  const base = parseMi(info72);
  return { ht: base.mt, called: base.called, own: base.calling, mode: base.mode, version: base.version, format: base.format, ep: base.ep, mi: base.mi };
}

/**
 * Parse the 41-bit CCH (tables 5.5–5.8): FN(2) + ID-half(12) +
 * M(3) + V(2) + F(2) + EP(1) + RSVD(1) + SLD(18).
 */
export function parseCch(info41) {
  return {
    fn: bitsToInt(info41, 0, 2),
    idHalf: bitsToInt(info41, 2, 14),
    mode: bitsToInt(info41, 14, 17),
    version: bitsToInt(info41, 17, 19),
    format: bitsToInt(info41, 19, 21),
    ep: info41[21] & 1,
    sld: info41.slice(23, 41),
  };
}

/**
 * Parse slow-data framing only (SLD): user octets are payload
 * and never leave phy.js. Voice (M = 1): 2× (CONT + 8 user bits) — the 8
 * user bits are reported as present, never their values. T1/T2/attached
 * data (M = 2, 3, 5): RSVD(5) + DP(2) + Format(4) + CONT + length(6).
 * @returns {{ kind: string, cont?: number, dp?: number, format?: number, length?: number }}
 */
export function parseSld(sld18, mode) {
  if (mode === 2 || mode === 3 || mode === 5) {
    return {
      kind: 'data',
      dp: bitsToInt(sld18, 5, 7),
      format: bitsToInt(sld18, 7, 11),
      cont: sld18[11] & 1,
      length: bitsToInt(sld18, 12, 18),
    };
  }
  return { kind: 'voice', cont: sld18[0] & 1 };
}

/** Parse the 17-bit END: ET(2) + ARQ(2) + Tx_Wait(4) + STAT(5) + RSVD(4). */
export function parseEnd(info17) {
  return {
    et: bitsToInt(info17, 0, 2),
    arq: bitsToInt(info17, 2, 4),
    txWait: bitsToInt(info17, 4, 8),
    stat: bitsToInt(info17, 8, 13),
  };
}

/**
 * MI_TYPE/MI_DET detail for ACK/NACK headers: MI_TYPE 0000 =
 * beacon ack with REASON, 0001 = ACK-ok, 0010 = NACK-resend, 0011 =
 * NACK-denied; MI_DET holds the reason number. Powersave = MI_TYPE 111
 * (counted by rows.js).
 */
export function parseMiDetail(mi11) {
  const type = bitsToInt(mi11, 0, 3);
  const det = bitsToInt(mi11, 3, 11);
  return { type, det };
}

/** True when the header stops the parser: manufacturer-specific V = 3. */
export function isManufacturerStop(version) {
  return version === 3;
}
