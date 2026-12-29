// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The 41-byte radio header: flags, the four callsign groups, P_FCS.
// Callsigns are opaque ASCII display strings (amateur radio): shown exactly
// as received, never resolved or looked up. Gateway routing letters
// (G/S) are displayed, never acted on.
import { CQCQCQ, DIRECT, HEADER_BYTES, parseFlag1, parseFlag2, parseFlag3, trimCallsign } from './codes.js';
import { checkPfcs } from './fec.js';

const ascii = bytes => bytes.map(b => String.fromCharCode(b & 0x7f)).join('');

/**
 * Parse the 41 header bytes. Flag 1 bit 7 = 1 marks a data
 * packet (DD scope): reported, never parsed further.
 * @returns {{ flags: object, flag2: object, flag3: object, dstRpt: string, depRpt: string, companion: string, own1: string, own2: string, direct: boolean, cq: boolean, data: boolean, pfcsOk: boolean }}
 */
export function parseHeader(header41) {
  const bytes = [...header41].map(b => b & 0xff);
  const flags = parseFlag1(bytes[0]);
  const flag2 = parseFlag2(bytes[1]);
  const flag3 = parseFlag3(bytes[2]);
  const dstRpt = trimCallsign(ascii(bytes.slice(3, 11)));
  const depRpt = trimCallsign(ascii(bytes.slice(11, 19)));
  const companion = trimCallsign(ascii(bytes.slice(19, 27)));
  const own1 = trimCallsign(ascii(bytes.slice(27, 35)));
  const own2 = trimCallsign(ascii(bytes.slice(35, 39)));
  return {
    flags, flag2, flag3, dstRpt, depRpt, companion, own1, own2,
    direct: dstRpt === DIRECT && depRpt === DIRECT,
    cq: companion === CQCQCQ,
    data: flags.data,
    pfcsOk: checkPfcs(bytes),
  };
}

/** True when the parsed header is a P_FCS-valid DV voice header. */
export function isVoiceHeader(parsed) {
  return parsed.pfcsOk && !parsed.data;
}

/** Header field names, in wire order. */
export const HEADER_FIELDS = Object.freeze([
  'flag1', 'flag2', 'flag3', 'dstRpt', 'depRpt', 'companion', 'own1', 'own2', 'pfcs',
]);

/** The header layout widths in bytes. */
export const HEADER_WIDTHS = Object.freeze([1, 1, 1, 8, 8, 8, 8, 4, 2]);

/** Sanity: widths sum to the 41 header bytes. */
export function headerWidthsOk() {
  return HEADER_WIDTHS.reduce((a, b) => a + b, 0) === HEADER_BYTES;
}
