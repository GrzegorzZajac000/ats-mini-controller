// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// Control Signalling Blocks: the Tier II opcodes
// and the Tier III subset the specification lists as useful for a listener (system identity,
// the TSCC heartbeat, grants, channel clearing). Parsing stops at the
// privacy indicators: PF keeps only the opcode, a manufacturer
// FID keeps opcode and FID, and nothing past either is ever read.
import { CRC_MASKS, decodeCrcBlock, splitNetSite } from './lc.js';

// Grants: LPCN, LCN, talkgroup/unit and source.
const GRANTS = new Set([0x30, 0x31, 0x32, 0x33, 0x34, 0x35, 0x36, 0x37]);
// Every other FID-0 opcode (CT_CSBK, C_AHOY, C_RAND, C_ACKD, C_ACKVIT,
// C_ACKU, P_MAINT and the unlisted rest) is counted by opcode, not parsed.
export const COUNTED_ONLY = Object.freeze(new Set([0x07, 0x1c, 0x1e, 0x1f, 0x20, 0x21, 0x2a]));

const id24 = (o, at) => ((o[at] << 16) | (o[at + 1] << 8) | o[at + 2]) >>> 0;

/**
 * Twelve CSBK (or MBC header) octets → the parsed event. `syncSource` is
 * the burst's SYNC family source ('bs' | 'ms' | 'ts'): CSBKO 0x38 is a BS
 * outbound activation from an MS but a talkgroup data grant from a BS.
 * Returns a frozen object with exactly the shown
 * fields, never throws.
 */
export function parseCsbk(octets12, { syncSource = 'bs' } = {}) {
  const o = Array.from(octets12 ?? []).map(v => v & 255);
  while (o.length < 12) o.push(0);
  const lb = (o[0] >> 7) & 1;
  const pf = (o[0] >> 6) & 1;
  const csbko = o[0] & 0x3f;
  const fid = o[1];
  if (pf === 1) return Object.freeze({ lb, pf: 1, csbko, encrypted: true, stop: 'E2' });
  if (fid !== 0) return Object.freeze({ lb, pf: 0, csbko, fid, manufacturer: true, encrypted: false, stop: 'E6' });
  const base = { lb, pf: 0, csbko, fid: 0, encrypted: false };
  // Tier II (FID 0).
  if (csbko === 0x04 || csbko === 0x05) {
    const so = o[2];
    const out = {
      ...base, op: csbko === 0x04 ? 'uuVReq' : 'uuAnsRsp', so,
      dst: id24(o, 4), src: id24(o, 7), encrypted: (so & 0x40) !== 0,
      emergency: (so & 0x80) !== 0,
    };
    if (csbko === 0x05) out.answer = o[3];
    return Object.freeze(out);
  }
  if (csbko === 0x26) {
    return Object.freeze({
      ...base, op: 'nack', aif: (o[2] >> 7) & 1, sourceType: (o[2] >> 6) & 1,
      serviceType: o[2] & 0x3f, reason: o[3],
    });
  }
  if (csbko === 0x3d) {
    return Object.freeze({
      ...base, op: 'preCsbk', dataCsbk: (o[2] >> 7) & 1, group: ((o[2] >> 6) & 1) === 1,
      cbf: o[3], dst: id24(o, 4), src: id24(o, 7),
    });
  }
  // 0x38 from a radio (MS/TS sync): the repeater activation.
  if (csbko === 0x38 && syncSource !== 'bs') {
    return Object.freeze({ ...base, op: 'bsDwnAct', bsAddress: id24(o, 4), src: id24(o, 7) });
  }
  // Tier III grants: LPCN(12) LCN(1) flag(1) emergency(1)
  // offset(1), then talkgroup/unit and source. Show channel and slot.
  if (GRANTS.has(csbko) || (csbko === 0x38 && syncSource === 'bs')) {
    const lpcn = (o[2] << 4) | (o[3] >> 4);
    const op = csbko === 0x38 ? 'tdGrant'
      : { 0x30: 'pvGrant', 0x31: 'tvGrant', 0x32: 'btvGrant', 0x33: 'pdGrant', 0x34: 'tdGrant', 0x35: 'pvGrantDx', 0x36: 'pdGrantDx', 0x37: 'pdGrant' }[csbko];
    return Object.freeze({
      ...base, op, lpcn, slot: ((o[3] >> 3) & 1) + 1, emergency: ((o[3] >> 1) & 1) === 1,
      group: op === 'tvGrant' || op === 'btvGrant' || op === 'tdGrant',
      dst: id24(o, 4), src: id24(o, 7),
    });
  }
  // C_ALOHA: 24 header bits (octets 2-4), C_SYScode (5-6), MS address (7-9).
  if (csbko === 0x19) {
    return Object.freeze({
      ...base, op: 'cAloha', sysCode: (o[5] << 8) | o[6], msAddress: id24(o, 7),
    });
  }
  // C_BCAST: announcement(5) in octet 2, C_SYScode (5-6); parms not parsed.
  if (csbko === 0x28) {
    return Object.freeze({
      ...base, op: 'cBcast', announcement: o[2] >> 3, sysCode: (o[5] << 8) | o[6],
    });
  }
  // C_MOVE: pcn(12) in octet 5 low nibble + octet 6, MS address (7-9).
  if (csbko === 0x39) {
    return Object.freeze({
      ...base, op: 'cMove', pcn: ((o[5] & 0x0f) << 8) | o[6], msAddress: id24(o, 7),
    });
  }
  // P_CLEAR: pcn(12), G/I in octet 3 bit 0, talkgroup/unit and source.
  if (csbko === 0x2e) {
    return Object.freeze({
      ...base, op: 'pClear', pcn: (o[2] << 4) | (o[3] >> 4), group: (o[3] & 1) === 1,
      dst: id24(o, 4), src: id24(o, 7),
    });
  }
  // P_PROTECT: kind(3) in octet 3 bits 1-3, G/I in bit 0 (access, not crypto).
  if (csbko === 0x2f) {
    return Object.freeze({
      ...base, op: 'pProtect', kind: (o[3] >> 1) & 0x07, group: (o[3] & 1) === 1,
      dst: id24(o, 4), src: id24(o, 7),
    });
  }
  return Object.freeze({ ...base, op: 'counted', countedOp: csbko });
}

/** A C_ALOHA / C_BCAST sysCode split; PAR is shown raw. */
export function splitSysCode(sysCode) {
  const { net, site } = splitNetSite((sysCode >> 14) & 3, (sysCode >> 2) & 0xfff);
  return Object.freeze({ model: (sysCode >> 14) & 3, net, site, par: sysCode & 3 });
}

/**
 * The 196 BPTC transmit positions of a data burst (dt 3, or dt 4 with
 * `mbc`) → parseCsbk's input. `syncSource` resolves 0x38.
 */
export function decodeCsbk(tx196, { mbc = false, syncSource = 'bs' } = {}) {
  const b = decodeCrcBlock(tx196, mbc ? CRC_MASKS.mbc : CRC_MASKS.csbk);
  if (!b.ok) return { ok: false, csbk: null, corrected: 0 };
  return { ok: true, csbk: parseCsbk(b.octets12, { syncSource }), corrected: b.corrected };
}
