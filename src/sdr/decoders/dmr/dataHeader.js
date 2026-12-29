// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// Data headers (DT 6): the common layout and the
// fields the specification shows; its gaps (C_RHEAD Class/Type, DD/SP_HEAD SP/DP,
// UDT_HEAD PF) stay raw octets o8/o9.
// DPF 15 (P_HEAD) stops after MFID: everything past it is proprietary.
// Never reads message content; never throws.
import { CRC_MASKS, decodeCrcBlock } from './lc.js';

/**
 * Twelve data-header octets → the shown fields. Common layout:
 * octet 0 = G/I, A, two type bits, DPF; octet 1 = SAP + four type bits;
 * octets 2-4 destination LLID, 5-7 source LLID, 8-9 type specific. BF
 * (blocks to follow, octet 8 bits 6-0) exists for DPF 1, 2, 3. Returns a
 * frozen object with exactly the shown fields, never throws.
 */
export function parseDataHeader(octets12) {
  const o = Array.from(octets12 ?? []).map(v => v & 255);
  while (o.length < 12) o.push(0);
  // DPF 15 (P_HEAD): octet 0 = SAP(4) DPF(4), octet 1 = MFID, then E7.
  const dpf = o[0] & 15;
  if (dpf === 15) {
    return Object.freeze({
      dpf: 15, sap: o[0] >> 4, mfid: o[1], proprietary: true, stop: 'E7',
      encrypted: false,
    });
  }
  const out = {
    dpf, gi: (o[0] >> 7) & 1, a: (o[0] >> 6) & 1, type2: (o[0] >> 4) & 3,
    sap: o[1] >> 4, type4: o[1] & 15,
    dst: ((o[2] << 16) | (o[3] << 8) | o[4]) >>> 0,
    src: ((o[5] << 16) | (o[6] << 8) | o[7]) >>> 0,
    o8: o[8], o9: o[9], encrypted: false,
  };
  if (dpf === 1 || dpf === 2 || dpf === 3) out.bf = o[8] & 0x7f;
  return Object.freeze(out);
}

/**
 * The 196 BPTC transmit positions of a DT-6 burst → parseDataHeader's
 * input (CRC-CCITT masked CCCC). Never throws.
 */
export function decodeDataHeader(tx196) {
  const b = decodeCrcBlock(tx196, CRC_MASKS.dataHeader);
  if (!b.ok) return { ok: false, header: null, corrected: 0 };
  return { ok: true, header: parseDataHeader(b.octets12), corrected: b.corrected };
}
