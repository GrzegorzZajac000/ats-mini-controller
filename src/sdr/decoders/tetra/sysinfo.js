// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The BNCH chain (124 type-1 bits, (140,124) block code, 2/3 RCPC, (216,101)
// interleave) and the SYSINFO PDU with D-MLE-SYSINFO. The
// SYSINFO names the cell: MCC/MNC come from the SYNC, LA/carrier/encClass
// from here. Frequencies come from the TS 100 392-15 band and duplex
// tables; encClass is 'none'/'available'/'unknown'.
import { createViterbi } from '../fec/viterbi.js';
import {
  INTERLEAVERS,
  RCPC_K,
  RCPC_POLYS,
  deinterleave,
  depunctureRate,
  scramblingBits,
  tetraCheckFcs,
} from './codes.js';
import { descramble } from './bsch.js';
import { deinterleaveSoft } from './interleave.js';

const vit = createViterbi({ k: RCPC_K, polys: [...RCPC_POLYS] });

/**
 * The 124-bit π/4-DQPSK SYSINFO, EN 300 392-2 V3.8.1 table 21.65
 * (p. 697–698): MAC PDU type (2) = 10 broadcast, broadcast type
 * (2) = 00 SYSINFO, main carrier (12), frequency band (4), offset (2),
 * duplex spacing (3), reverse operation (1), common SCCHs (2),
 * MS_TXPWR_MAX_CELL (3), RXLEV_ACCESS_MIN (4), ACCESS_PARAMETER (4),
 * RADIO_DOWNLINK_TIMEOUT (4), hyperframe/cipher-key flag (1), hyperframe
 * number or CCK id (16), optional field flag (2), optional field (20), then
 * the TM-SDU D-MLE-SYSINFO (42: LA 14, subscriber class 16, BS service
 * details 12, table 18.19). The 28-bit reserved element is D8PSK only.
 * 4 + 12 + 4 + 2 + 3 + 1 + 2 + 3 + 4 + 4 + 4 + 1 + 16 + 2 + 20 + 42 = 124.
 */
export const SYSINFO_FIELDS = Object.freeze({
  macType: [0, 2], broadcastType: [2, 2], main: [4, 12], band: [16, 4], offset: [20, 2],
  duplex: [22, 3], reverse: [25, 1], scchCount: [26, 2], txPowerMax: [28, 3], rxLevMin: [31, 4],
  accessParam: [35, 4], radioTimeout: [39, 4], cipherFlag: [43, 1], hyperOrCck: [44, 16],
  optionalFlag: [60, 2], optional: [62, 20], la: [82, 14], subscriberClass: [96, 16], bsServices: [112, 12],
});

/**
 * The air interface encryption service bit of the 12 BS service details
 * (table 18.26, p. 535: registration, de-registration, priority cell,
 * minimum mode, migration, system wide services, voice, circuit data,
 * reserved, SNDCP, air interface encryption, advanced link): the 11th of
 * 12, MSB first, i.e. bit 1 of the 12-bit value and SYSINFO bit 122.
 */
export const ENC_SERVICE_SHIFT = 1;
export const ENC_SERVICE_BIT = SYSINFO_FIELDS.bsServices[0] + 12 - 1 - ENC_SERVICE_SHIFT;

function intOf(bits, from, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | bits[from + i];
  return v >>> 0;
}

const OFFSET_HZ = Object.freeze([0, 6250, -6250, 12500]);

/**
 * Decode one 216-bit FN18 block-2 (hard bits) with scrambling code `e` to
 * its 124 SYSINFO type-1 bits. `ok` only when the FCS passes.
 */
export function decodeSysinfoBlock(blk216, e) {
  if (!(blk216 instanceof Uint8Array) || blk216.length !== 216) return { ok: false, info: null };
  const type4 = descramble(blk216, e);
  const type3 = deinterleave(type4, INTERLEAVERS.schHd);
  const soft = depunctureRate(Int8Array.from(type3, b => (b === 1 ? 100 : -100)), '2/3', 576);
  const type2 = vit.decode(soft);
  const fcsBlock = Uint8Array.from(type2.slice(0, 140), b => b & 1);
  if (!tetraCheckFcs(fcsBlock)) return { ok: false, info: null };
  return { ok: true, info: Uint8Array.from(type2.slice(0, 124), b => b & 1) };
}

/** Soft-input variant (Int8Array, positive = bit 1), same contract. */
export function decodeSysinfoSoft(soft216, e) {
  if (!(soft216 instanceof Int8Array) || soft216.length !== 216) return { ok: false, info: null };
  const type4 = descrambleSoft(soft216, e);
  const type3 = deinterleaveSoft(type4, INTERLEAVERS.schHd);
  const soft = depunctureRate(type3, '2/3', 576);
  const type2 = vit.decode(soft);
  const fcsBlock = Uint8Array.from(type2.slice(0, 140), b => b & 1);
  if (!tetraCheckFcs(fcsBlock)) return { ok: false, info: null };
  return { ok: true, info: Uint8Array.from(type2.slice(0, 124), b => b & 1) };
}

function descrambleSoft(soft4, e) {
  // Sign flip where the sequence is 1 (same bits descramble).
  const p = scramblingBits(e, soft4.length);
  const out = new Int8Array(soft4.length);
  for (let i = 0; i < soft4.length; i++) out[i] = p[i] === 1 ? -soft4[i] : soft4[i];
  return out;
}

/**
 * Parse 124 SYSINFO type-1 bits (table 21.65, SYSINFO_FIELDS). Returns null
 * when the block is not a SYSINFO: MAC PDU type ≠ 10 (broadcast) or
 * broadcast type ≠ 00 (01 ACCESS-DEFINE, 10 SYSINFO-DA, 11 reserved). On
 * FN18 block 2 a passing FCS alone does not make a SYSINFO: an SCH/HD
 * MAC-RESOURCE passes it too.
 */
export function parseSysinfo(info124) {
  if (!(info124 instanceof Uint8Array) || info124.length !== 124) throw new Error('tetra sysinfo: SYSINFO needs 124 bits');
  const f = name => intOf(info124, SYSINFO_FIELDS[name][0], SYSINFO_FIELDS[name][1]);
  if (f('macType') !== 0b10 || f('broadcastType') !== 0b00) return null;
  const bsServices = f('bsServices');
  return Object.freeze({
    macType: f('macType'),
    broadcastType: f('broadcastType'),
    carrier: Object.freeze({
      main: f('main'),
      band: f('band'),
      offset: f('offset'),
      duplex: f('duplex'),
      reverse: f('reverse'),
    }),
    scchCount: f('scchCount'),
    txPowerMax: f('txPowerMax'),
    rxLevMin: f('rxLevMin'),
    accessParam: f('accessParam'),
    radioTimeout: f('radioTimeout'),
    cipherFlag: f('cipherFlag'),
    hyperOrCck: f('hyperOrCck'),
    optionalFlag: f('optionalFlag'),
    optional: f('optional'),
    mleSysinfo: Object.freeze({
      la: f('la'),
      subscriberClass: f('subscriberClass'),
      bsServices,
      encAvailable: ((bsServices >> ENC_SERVICE_SHIFT) & 1) === 1,
    }),
  });
}

/** encClass: 'none' when the bit is 0, 'available' when 1. */
export function encClassOf(sysinfo) {
  return sysinfo.mleSysinfo.encAvailable ? 'available' : 'none';
}

// ETSI TS 100 392-15 V1.5.1 (2011-02), table 1: the frequency band
// element's reference/base frequency is band × 100 MHz for 0001…1001;
// 0000 and 1010…1111 are reserved. Table 2: the duplex spacing (MHz) per
// band row and duplex spacing value 000…110; null = "note 1" (reserved);
// 111 = "defined by other means" (note 3) for every defined band.
const DUPLEX_MHZ = Object.freeze({
  1: Object.freeze([1.6, 4.5, 0, null, null, null, null]),
  2: Object.freeze([10, null, 0, null, null, null, null]),
  3: Object.freeze([10, 36, 0, 8, 18, null, null]),
  4: Object.freeze([10, 7, 0, 8, 5, 9.5, null]),
  5: Object.freeze([10, null, 0, null, null, null, null]),
  6: Object.freeze([10, null, 0, null, 30, null, null]),
  7: Object.freeze([null, null, 0, null, 30, null, null]),
  8: Object.freeze([null, 45, 0, 18, null, null, null]),
  9: Object.freeze([null, 45, 0, 18, 39, null, null]),
});

/** Base frequency in Hz of a frequency band element, null when reserved (TS 100 392-15 table 1). */
export function baseHzOf(band) {
  return Number.isInteger(band) && band >= 1 && band <= 9 ? band * 100_000_000 : null;
}

/** Duplex spacing in Hz for (band, duplex value), null when reserved or "other means" (TS 100 392-15 table 2). */
export function duplexHzOf(band, duplex) {
  const mhz = DUPLEX_MHZ[band]?.[duplex];
  return Number.isFinite(mhz) ? Math.round(mhz * 1_000_000) : null;
}

/**
 * Carrier frequencies in Hz from the five carrier elements (EN 300 392-2
 * 21.4.4.1, 21.5.2): downlink = base(band) + main × 25 kHz + offset;
 * uplink = downlink − duplex (normal) or + duplex (reverse). Offsets 00 0,
 * 01 +6.25, 10 −6.25, 11 +12.5 kHz. Returns null when the band is reserved
 * or the carrier elements are 0/0 ("no CA main carrier", table 21.65 note
 * 3: band 0 is reserved); `uplinkHz` is null when the duplex value is reserved or "other means".
 */
export function carrierHz(carrier) {
  if (!carrier) return null;
  const base = baseHzOf(carrier.band);
  if (base === null || !Number.isInteger(carrier.main) || carrier.main < 0) return null;
  const downlinkHz = base + carrier.main * 25_000 + (OFFSET_HZ[carrier.offset] ?? 0);
  const duplex = duplexHzOf(carrier.band, carrier.duplex);
  const uplinkHz = duplex === null ? null : carrier.reverse === 1 ? downlinkHz + duplex : downlinkHz - duplex;
  return { downlinkHz, uplinkHz };
}

/**
 * Decode and parse an FN18 block-2 with scrambling code `e`.
 * @returns {{ ok: boolean, sysinfo: object|null }}
 */
export function decodeSysinfo(blk216, e) {
  const { ok, info } = decodeSysinfoBlock(blk216, e);
  if (!ok) return { ok: false, sysinfo: null };
  const sysinfo = parseSysinfo(info);
  return sysinfo === null ? { ok: false, other: true, sysinfo: null } : { ok: true, sysinfo };
}

/** Soft-input variant of decodeSysinfo. */
export function decodeSysinfoSoftParsed(soft216, e) {
  const { ok, info } = decodeSysinfoSoft(soft216, e);
  if (!ok) return { ok: false, sysinfo: null };
  const sysinfo = parseSysinfo(info);
  return sysinfo === null ? { ok: false, other: true, sysinfo: null } : { ok: true, sysinfo };
}
