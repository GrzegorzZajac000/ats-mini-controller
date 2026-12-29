// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// ACARS over AVLC by the empirical rule. The two
// header octets are not known, so they are only counted; octets 3 … end
// are tried as an ACARS block (with or without SOH, with or
// without odd parity, with or without a BCS) and read as the ACARS
// clean-room specification says. Written here from that spec rather than imported from
// acars/** (acars/decoder.js would bring the whole MSK
// decoder into the vdl2 Worker chunk).

const SOH = 0x01;
const STX = 0x02;
const ETX = 0x03;
const ETB = 0x17;
const HEADER = 12; // mode, address 7, TAK, label 2, block id
/** Reflected x¹⁶ + x¹² + x⁵ + 1 (0x8408), init 0, no final XOR; over the covered bytes plus the BCS gives 0. */
const BCS_POLY_REFLECTED = 0x8408;
const BCS_INIT = 0x0000;

function bcsResidue(bytes, to) {
  let r = BCS_INIT;
  for (let i = 0; i < to; i++) {
    r ^= bytes[i];
    for (let k = 0; k < 8; k++) r = r & 1 ? (r >>> 1) ^ BCS_POLY_REFLECTED : r >>> 1;
  }
  return r;
}

const charOf = c => String.fromCharCode(c & 0x7f);

/** Controls dropped except CR / LF; CR LF (or a lone one) is a line break. */
function cleanText(codes) {
  let out = '';
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i] & 0x7f;
    if (c === 0x0d) {
      out += '\n';
      if ((codes[i + 1] & 0x7f) === 0x0a) i += 1;
    } else if (c === 0x0a) out += '\n';
    else if (c >= 0x20 && c < 0x7f) out += String.fromCharCode(c);
  }
  return out;
}

/** The fields of a well-formed covered block (mode … suffix), or null. */
function parseBlock(cov) {
  const after = cov[HEADER] & 0x7f;
  let raw;
  if (after === STX) raw = cov.subarray(HEADER + 1, cov.length - 1);
  else if ((after === ETX || after === ETB) && cov.length === HEADER + 1) raw = cov.subarray(0, 0);
  else return null;
  const l1 = cov[10] & 0x7f;
  const id = cov[11] & 0x7f;
  const downlink = id >= 0x30 && id <= 0x39;
  return {
    mode: charOf(cov[0]),
    reg: Array.from(cov.subarray(1, 8), charOf).join('').replace(/^\.+/, ''),
    label: l1 === 0x7f ? `${charOf(cov[9])}DEL` : charOf(cov[9]) + charOf(cov[10]),
    blockId: id === 0 ? '' : charOf(id),
    text: cleanText(downlink && raw.length >= 10 ? raw.subarray(10) : raw),
  };
}

/** The header octets plus the shortest ACARS block. */
export const AOA_MIN_INFO = 2 + 13;
/** Once a real capture shows the dominant header value, it goes here and is required. */
export const AOA_HEADER = null;

const oddParity = b => {
  let v = b & 0xff;
  v ^= v >>> 4;
  v ^= v >>> 2;
  v ^= v >>> 1;
  return (v & 1) === 1;
};
const printable = c => c >= 0x20 && c < 0x7f;
const isSuffix = c => (c & 0x7f) === ETX || (c & 0x7f) === ETB;

/** The covered bytes (mode … suffix) are all odd parity or all 7-bit, and well formed. */
function wellFormed(cov) {
  const parity = cov.every(oddParity);
  if (!parity && cov.some(b => b & 0x80)) return false;
  const c = i => cov[i] & 0x7f;
  if (!printable(c(0))) return false;
  for (let i = 1; i < 8; i++) if (!printable(c(i))) return false;
  if (!printable(c(9)) || !(printable(c(10)) || c(10) === 0x7f)) return false;
  if (!(c(11) === 0 || printable(c(11)))) return false;
  if (c(12) === STX) {
    for (let i = 13; i < cov.length - 1; i++) if (!printable(c(i)) && c(i) !== 0x0d && c(i) !== 0x0a) return false;
  }
  return true;
}

/**
 * An AVLC information field → `{ header, acars: { mode, reg, label, blockId,
 * text } }` or null. `header` is the first two octets as 4 hex digits.
 */
export function parseAoa(info) {
  if (info.length < AOA_MIN_INFO) return null;
  const header = ((info[0] << 8) | info[1]).toString(16).toUpperCase().padStart(4, '0');
  if (AOA_HEADER !== null && header !== AOA_HEADER) return null;
  let p = info.subarray(2);
  if ((p[0] & 0x7f) === SOH) p = p.subarray(1);
  const L = p.length;
  // Candidates: suffix BCS DEL, suffix BCS, suffix alone (a BCS, when there, must check).
  const tries = [];
  if (L >= 4 && (p[L - 1] & 0x7f) === 0x7f && isSuffix(p[L - 4])) tries.push({ end: L - 3, bcs: true });
  if (L >= 3 && isSuffix(p[L - 3])) tries.push({ end: L - 2, bcs: true });
  if (isSuffix(p[L - 1])) tries.push({ end: L, bcs: false });
  for (const t of tries) {
    const cov = p.subarray(0, t.end);
    if (cov.length < HEADER + 1 || !wellFormed(cov)) continue;
    if (t.bcs && bcsResidue(p, t.end + 2) !== 0) continue;
    const b = parseBlock(cov);
    if (!b) continue;
    return { header, acars: b };
  }
  return null;
}
