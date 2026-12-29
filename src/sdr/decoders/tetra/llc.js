// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The LLC basic link (table 21.1). Type + N(R)/N(S) are parsed and the TL-SDU
// is passed up (BL-UDATA too: network broadcasts ride it); nothing is
// stored, and the advanced-link PDUs (AL-*) are counted only (packet data
// past neighbour/MLE broadcast is out of scope). The optional
// 32-bit FCS rides opaque: it is stripped, never verified here.
export const LLC_TYPES = Object.freeze({
  0b0000: 'adata',
  0b0001: 'data',
  0b0010: 'udata',
  0b0011: 'ack',
  0b0100: 'adataFcs',
  0b0101: 'dataFcs',
  0b0110: 'udataFcs',
  0b0111: 'ackFcs',
});

/**
 * Parse one LLC basic-link PDU (table 21.1, tables 21.4–21.11,
 * with BL-ADATA with FCS 0100 and BL-UDATA with FCS 0110). Returns a
 * frozen object with the TL-SDU for the layer above:
 * - BL-ADATA: { pdu: 'adata', nr, ns, fcs, tlsdu } (type + N(R) + N(S));
 * - BL-DATA: { pdu: 'data', ns, fcs, tlsdu }; BL-ACK: { pdu: 'ack', nr,
 *   fcs, tlsdu };
 * - BL-UDATA: { pdu: 'udata', fcs, tlsdu } — the MLE's network broadcast
 *   (D-NWRK-BROADCAST) and other unacknowledged signalling arrive here
 *   (TL-UNITDATA, 18.3.5.x b), so the TL-SDU goes up to the same MLE
 *   parser; nothing of it is stored, and CMCE SDS/STATUS content still
 *   never leaves cmce.js;
 * - anything else (advanced link, supplementary, layer-2 signalling,
 *   short input): { pdu: 'unknown', counted: true }.
 * The optional 32-bit FCS is stripped, not verified. Never throws on
 * array-likes.
 */
export function parseLlc(bits) {
  const b = bits instanceof Uint8Array ? bits : Uint8Array.from(bits ?? []);
  const counted = Object.freeze({ counted: true });
  if (b.length < 4) return Object.freeze({ pdu: 'unknown', ...counted });
  const type = ((b[0] & 1) << 3) | ((b[1] & 1) << 2) | ((b[2] & 1) << 1) | (b[3] & 1);
  if (type > 0b0111) return Object.freeze({ pdu: 'unknown', ...counted });
  const withFcs = (type & 0b0100) !== 0;
  const base = type & 0b0011;
  const head = 4 + (base === 0b00 ? 2 : base === 0b10 ? 0 : 1);
  const need = head + (withFcs ? 32 : 0);
  if (b.length < need) return Object.freeze({ pdu: 'unknown', ...counted });
  const end = withFcs ? b.length - 32 : b.length;
  const tlsdu = b.slice(head, end);
  if (base === 0b00) return Object.freeze({ pdu: 'adata', nr: b[4] & 1, ns: b[5] & 1, fcs: withFcs, tlsdu });
  if (base === 0b01) return Object.freeze({ pdu: 'data', ns: b[4] & 1, fcs: withFcs, tlsdu });
  if (base === 0b10) return Object.freeze({ pdu: 'udata', fcs: withFcs, tlsdu });
  return Object.freeze({ pdu: 'ack', nr: b[4] & 1, fcs: withFcs, tlsdu });
}
