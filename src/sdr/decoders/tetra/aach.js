// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The shortened RM(30,14) code and ACCESS-ASSIGN on the AACH.
// The AACH rides the broadcast block of every downlink slot
// and holds exactly one PDU, ACCESS-ASSIGN, with no TM-SDU: header (2) +
// field 1 (6) + field 2 (6). Access-field details (IMM/WT/Nu) live in
// ACCESS-DEFINE and are counted only.
import { RM_30_14, scramblingBits } from './codes.js';
import { extendedColourCode } from './bsch.js';

function bitsToInt(bits, from, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | (bits[from + i] & 1);
  return v >>> 0;
}

/**
 * Parse the 14 AACH type-1 bits: header (2) + field 1 (6) +
 * field 2 (6). Frame-18 header 11 reads field 1 as the traffic usage
 * marker; the access-field details live in ACCESS-DEFINE (counted only).
 */
export function parseAach(info14) {
  if (!(info14 instanceof Uint8Array) || info14.length !== 14) throw new Error('tetra aach: AACH needs 14 bits');
  const header = bitsToInt(info14, 0, 2);
  return Object.freeze({ header, field1: bitsToInt(info14, 2, 6), field2: bitsToInt(info14, 8, 6) });
}

/** A 6-bit access field as its usage marker (table 21.82). */
export function usageMarker(field6) {
  if (field6 === 0b000011) return 'UMr';
  if (field6 === 0b000010) return 'UMc';
  if (field6 === 0b000001) return 'UMa';
  if (field6 === 0b000000) return 'UMx';
  return 'UMt';
}

const HEADER_MEAN = Object.freeze([
  'downlink common, uplink common only',
  'downlink by field 1, uplink common and assigned',
  'downlink by field 1, uplink assigned only',
  'downlink by field 1, uplink by field 2',
]);
const HEADER_MEAN_18 = Object.freeze([
  'uplink common only',
  'uplink common and assigned',
  'uplink assigned only',
  'uplink common and assigned, field 1 is the traffic usage marker',
]);

/**
 * The parsed AACH with its reading per table 21.82 (frames 1–17) and
 * table 21.83 (frame 18), EN 300 392-2 V3.8.1 p. 713–714:
 * - frames 1–17: header 00 → field 1 and 2 are access fields; 01/10 →
 *   field 1 the downlink usage marker, field 2 an access field; 11 →
 *   field 1 the downlink, field 2 the uplink usage marker;
 * - frame 18: header 00/01/10 → both fields are access fields; 11 →
 *   field 1 the traffic usage marker (UMt), field 2 an access field.
 * `um1`/`um2` are null where the field is an access field, never a usage
 * marker read off an access field. UMt values are matched against
 * MAC-RESOURCE grants.
 */
export function describeAach(info14, { frame18 = false } = {}) {
  const { header, field1, field2 } = parseAach(info14);
  const um1Here = frame18 ? header === 0b11 : header !== 0b00;
  const um2Here = !frame18 && header === 0b11;
  const headerMean = frame18 ? HEADER_MEAN_18[header] : HEADER_MEAN[header];
  return Object.freeze({
    header, field1, field2, headerMean,
    um1: um1Here ? usageMarker(field1) : null,
    um2: um2Here ? usageMarker(field2) : null,
  });
}

/**
 * Decode one 30-bit broadcast block with scrambling code `net` ({ mcc,
 * mnc, colour }) to its 14 ACCESS-ASSIGN type-1 bits. `ok` only when the
 * RM(30,14) syndrome table accepts the word (radius 2, and at
 * radius + 1 every pattern is detected, none miscorrected, since dmin = 6).
 */
export function decodeAachBlock(bb30, net) {
  if (!(bb30 instanceof Uint8Array) || bb30.length !== 30 || !net) return { ok: false, info: null };
  const e = extendedColourCode({ mcc: net.mcc, mnc: net.mnc, colour: net.colour });
  const p = scramblingBits(e, 30);
  let word = 0;
  for (let i = 0; i < 30; i++) word |= (((bb30[i] & 1) ^ p[i]) << (29 - i));
  const r = RM_30_14.decode(word >>> 0);
  if (!r.ok) return { ok: false, info: null };
  const info = new Uint8Array(14);
  for (let i = 0; i < 14; i++) info[i] = (r.data >> (13 - i)) & 1;
  return { ok: true, info };
}
