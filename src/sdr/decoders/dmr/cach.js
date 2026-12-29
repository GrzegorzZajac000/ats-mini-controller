// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The 24 CACH bits in transmit order and the TACT
// (AT, TC, LCSS(2) + Hamming(7,4)). The 17-bit payload row is handed
// on raw; the Short LC assembly is layer 2's.
import { HAMMING_7_4 } from './codes.js';

// Index (0 = first sent) of each field in the 24 CACH bits.
const TACT_AT = [0, 4, 8, 12, 14, 18, 22];
const PAYLOAD_AT = [1, 2, 3, 5, 6, 7, 9, 10, 11, 13, 15, 16, 17, 19, 20, 21, 23];

function tactWord(cach) {
  let w = 0;
  for (const i of TACT_AT) w = (w << 1) | cach[i];
  return w;
}

/** True when the 7 TACT bits are exactly a codeword (zero syndrome): the evidence the polarity score reads. */
export function tactClean(cach) {
  const r = HAMMING_7_4.decode(tactWord(cach));
  return r.ok && r.corrected === 0;
}

/** → { ok, at, tc, lcss, payload17, errors } from the 24 CACH bits (Uint8Array, first sent first). */
export function decodeCach(cach) {
  const r = HAMMING_7_4.decode(tactWord(cach));
  let payload17 = 0;
  for (const i of PAYLOAD_AT) payload17 = (payload17 << 1) | cach[i];
  return {
    ok: r.ok,
    at: (r.data >> 3) & 1,
    tc: (r.data >> 2) & 1,
    lcss: r.data & 3,
    payload17,
    errors: r.corrected,
  };
}
