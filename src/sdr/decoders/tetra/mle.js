// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// MLE broadcast (D-MLE-SYNC/SYSINFO ride inside SYNC/SYSINFO, parsed by
// bsch.js/sysinfo.js; D-NWRK-BROADCAST carries the neighbour table) and
// MM (only the location-update family is read; security PDUs and
// security elements are counted, never parsed — E3).
// MCC/MNC values are shown as numbers only (no E.212 table yet).
// The O-bit/P-bit layout of D-NWRK-BROADCAST and the neighbour
// element follows annex E.2.1 and table E.18; the D-LOCATION UPDATE
// ACCEPT P-bits follow table 16.11 under annex E.1.1.
import { parseLlc } from './llc.js';

/** MLE protocol discriminator values (table 18.87). */
export const MLE_DISC = Object.freeze({ 1: 'mm', 2: 'cmce', 4: 'sndcp', 5: 'mle', 6: 'management' });
/** MLE protocol PDU types, downlink (table 18.85). */
export const MLE_PDU = Object.freeze({ 2: 'nwrkBroadcast', 3: 'extension', 7: 'extended' });
/** MM PDU types, downlink (table 16.75). */
export const MM_PDU = Object.freeze({
  0b0101: 'locationAccept', 0b0110: 'command', 0b0111: 'reject', 0b1001: 'proceeding',
  0b1010: 'groupAttachDetach', 0b1011: 'groupAttachDetachAck', 0b1100: 'mmStatus', 0b1111: 'notSupported',
});
/** MM security PDUs (392-7, unread): counted, never parsed. */
export const MM_SECURITY = Object.freeze([0b0000, 0b0001, 0b0010, 0b0011, 0b0100]);

/**
 * Neighbour-cell-information optional (type 2) elements in order (table
 * 18.64). The element is a set of information elements under the MLE
 * rules of annex E.2.1 (table E.18, p. 1317): the 22-bit head (cell id 5,
 * reselect types 2, synchronised 1, cell load 2, main carrier 12), then an
 * O-bit; when it is 1, one P-bit per entry below, each immediately
 * followed by its element when set. An absent MCC/MNC/LA inherits the
 * serving cell's value (table 18.64 note 2); an absent main carrier
 * number extension means the serving cell's band/offset/duplex/reverse
 * (note 1).
 */
export const NEIGHBOUR_OPTIONALS = Object.freeze([
  ['ext', 10], ['mcc', 10], ['mnc', 14], ['la', 14], ['maxPower', 3],
  ['minRx', 4], ['subClass', 16], ['bsServices', 12], ['timeshare', 5], ['frameOffset', 6],
]);

function intOf(bits, from, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | (bits[from + i] & 1);
  return v >>> 0;
}

function asBits(bits) {
  return bits instanceof Uint8Array ? bits : Uint8Array.from(bits ?? []);
}

/**
 * A neighbour's main carrier elements (table 18.54): the 10-bit main
 * carrier number extension is band (4) + offset (2) + duplex (3) +
 * reverse (1); without it the serving cell's elements apply (table 18.64
 * note 1). null when neither is known.
 */
export function neighbourCarrier(neighbour, servingCarrier = null) {
  if (neighbour.ext !== null && neighbour.ext !== undefined) {
    const x = neighbour.ext;
    return { main: neighbour.main, band: (x >> 6) & 0xf, offset: (x >> 4) & 0x3, duplex: (x >> 1) & 0x7, reverse: x & 1 };
  }
  if (!servingCarrier) return null;
  return { main: neighbour.main, band: servingCarrier.band, offset: servingCarrier.offset, duplex: servingCarrier.duplex, reverse: servingCarrier.reverse };
}

/**
 * Parse one neighbour-cell-information element for CA at `at` (table
 * 18.64 under annex E.2.1, see NEIGHBOUR_OPTIONALS). Returns { next,
 * neighbour } or { next: -1, neighbour: null } when the input ends
 * mid-element. `serving` is { mcc, mnc, la } for the inherit rule.
 */
export function parseNeighbour(bits, at, serving = {}) {
  const b = asBits(bits);
  if (at < 0 || at + 23 > b.length) return { next: -1, neighbour: null };
  const neighbour = {
    cellId: intOf(b, at, 5),
    reselectTypes: intOf(b, at + 5, 2),
    synchronised: b[at + 7] & 1,
    cellLoad: intOf(b, at + 8, 2),
    main: intOf(b, at + 10, 12),
    mcc: serving.mcc ?? null,
    mnc: serving.mnc ?? null,
    la: serving.la ?? null,
    ext: null, maxPower: null, minRx: null, subClass: null,
    bsServices: null, timeshare: null, frameOffset: null,
  };
  const inherited = { mcc: true, mnc: true, la: true };
  let pos = at + 23;
  if ((b[at + 22] & 1) === 1) {
    for (const [name, len] of NEIGHBOUR_OPTIONALS) {
      if (pos >= b.length) return { next: -1, neighbour: null };
      const present = (b[pos++] & 1) === 1;
      if (!present) continue;
      if (pos + len > b.length) return { next: -1, neighbour: null };
      neighbour[name] = intOf(b, pos, len);
      if (name === 'mcc' || name === 'mnc' || name === 'la') inherited[name] = false;
      pos += len;
    }
  }
  neighbour.inherited = Object.freeze({ ...inherited });
  return { next: pos, neighbour: Object.freeze(neighbour) };
}

/**
 * Parse D-NWRK-BROADCAST (table 18.2 under annex E.2.1; table E.18):
 * PDU type 010 + cell re-select parameters (16) + cell load CA (2) +
 * O-bit; when 1, a P-bit + TETRA network time (48) and a P-bit + number of
 * CA neighbour cells (3), then that many neighbour elements (no P-bit
 * before each, note 3). Count 000 = "no neighbour cell information
 * available" (table 18.71). Short or mistyped input parses as counted.
 */
export function parseNwrkBroadcast(bits, serving = {}) {
  const b = asBits(bits);
  const bad = Object.freeze({ ok: false, counted: true, neighbours: Object.freeze([]) });
  if (b.length < 22 || intOf(b, 0, 3) !== 0b010) return bad;
  const reselect = intOf(b, 3, 16);
  const cellLoad = intOf(b, 19, 2);
  const none = Object.freeze({ ok: true, reselect, cellLoad, time: null, neighbours: Object.freeze([]) });
  if ((b[21] & 1) === 0) return none;
  let pos = 22;
  let time = null;
  if (pos >= b.length) return bad;
  if ((b[pos++] & 1) === 1) {
    if (pos + 48 > b.length) return bad;
    time = 0;
    for (let i = 0; i < 48; i++) time = time * 2 + (b[pos + i] & 1);
    pos += 48;
  }
  if (pos >= b.length) return bad;
  if ((b[pos++] & 1) === 0) return Object.freeze({ ...none, time });
  if (pos + 3 > b.length) return bad;
  const count = intOf(b, pos, 3);
  pos += 3;
  const neighbours = [];
  for (let n = 0; n < count; n++) {
    const r = parseNeighbour(b, pos, serving);
    if (r.next < 0) return bad;
    neighbours.push(r.neighbour);
    pos = r.next;
  }
  return Object.freeze({ ok: true, reselect, cellLoad, time, neighbours: Object.freeze(neighbours) });
}

/** D-LOCATION UPDATE ACCEPT type-2 elements in order (table 16.11): SSI,
 * address extension, subscriber class, energy saving information, SCCH
 * information and distribution on 18th frame. */
export const MM_ACCEPT_TYPE2 = Object.freeze([['ssi', 24], ['addressExt', 24], ['subClass', 16], ['energySaving', 14], ['scch', 6]]);

/**
 * Parse one MM PDU after the discriminator. Only the
 * location-update family is read: D-LOCATION UPDATE ACCEPT (table 16.11)
 * yields { pdu: 'locationAccept', ok: true, acceptType } (`ok: false` when
 * the PDU is cut short). Annex E.1.1: after the
 * accept type an O-bit; when 1, one P-bit per MM_ACCEPT_TYPE2 element,
 * each followed by its element when set (the SSI and MNI are skipped, never
 * read out), then the M-bit chain of type-3/4 elements (M + 4-bit id +
 * 11-bit length + data), skipped by length and counted (no element-id
 * registry yet), so `la` reads from the serving cell passed in by the
 * engine. MM security PDUs (0000–0100) stop at E3 with presence only.
 */
export function parseMm(bits, serving = {}) {
  const b = asBits(bits);
  if (b.length < 4) return Object.freeze({ pdu: 'unknown', counted: true });
  const type = intOf(b, 0, 4);
  if (MM_SECURITY.includes(type)) return Object.freeze({ pdu: 'security', stop: 'E3', counted: true });
  const name = MM_PDU[type];
  if (!name) return Object.freeze({ pdu: 'unknown', counted: true });
  if (name !== 'locationAccept') return Object.freeze({ pdu: name, counted: true });
  // Every element is bounds-checked; a PDU cut inside
  // the accept type, a type-2 element or a type-3/4 element (or carrying
  // the reserved length 0) is rejected (`ok: false`), never shown.
  const cut = Object.freeze({ pdu: 'locationAccept', ok: false, counted: true });
  if (b.length < 8) return cut;
  const acceptType = intOf(b, 4, 3);
  let elements = 0;
  let pos = 8;
  if ((b[7] & 1) === 1) {
    for (const [, len] of MM_ACCEPT_TYPE2) {
      if (pos >= b.length) return cut;
      if ((b[pos++] & 1) === 1) {
        if (pos + len > b.length) return cut;
        pos += len;
      }
    }
    // The M-bit after the last type-2 element; each set M-bit precedes a
    // type-3/4 element (4-bit id + 11-bit length + data), the last M-bit of
    // the PDU is 0 (E.1.1). A PDU ending right after its type-2 elements is
    // taken as complete.
    while (pos < b.length && (b[pos] & 1) === 1) {
      if (pos + 16 > b.length) return cut;
      const len = intOf(b, pos + 5, 11);
      pos += 16;
      if (len === 0 || pos + len > b.length) return cut;
      pos += len;
      elements++;
      if (elements > 64) return cut;
    }
  }
  return Object.freeze({ pdu: 'locationAccept', ok: true, acceptType, la: serving.la ?? null, elements, counted: elements > 0 });
}

/** Parse one MLE protocol PDU after the discriminator (type + dispatch). */
export function parseMleProto(bits, serving = {}) {
  const b = asBits(bits);
  if (b.length < 3) return Object.freeze({ pdu: 'unknown', counted: true });
  const type = intOf(b, 0, 3);
  if (type === 0b010) {
    const r = parseNwrkBroadcast(b, serving);
    return Object.freeze({ pdu: 'nwrkBroadcast', ...r });
  }
  if (type === 0b011) return Object.freeze({ pdu: 'extension', counted: true });
  if (type === 0b111) {
    if (b.length < 7) return Object.freeze({ pdu: 'extended', counted: true });
    return Object.freeze({ pdu: 'extended', ext: intOf(b, 3, 4), counted: true });
  }
  return Object.freeze({ pdu: 'cellChange', counted: true });
}

/**
 * Parse one TL-SDU as MLE: the 3-bit protocol discriminator, MSB first,
 * then the layer-3 PDU. MM and MLE-protocol PDUs parse
 * here; CMCE PDUs pass through as `cmceBits` for cmce.js; SNDCP and the
 * management entity are counted only.
 */
export function parseMle(tlsdu, serving = {}) {
  const b = asBits(tlsdu);
  if (b.length < 3) return Object.freeze({ disc: null, layer: 'unknown', counted: true });
  const disc = intOf(b, 0, 3);
  const layer = MLE_DISC[disc] ?? 'unknown';
  if (layer === 'mm') return Object.freeze({ disc, layer, mm: parseMm(b.slice(3), serving) });
  if (layer === 'cmce') return Object.freeze({ disc, layer, cmceBits: b.slice(3) });
  if (layer === 'mle') return Object.freeze({ disc, layer, mle: parseMleProto(b.slice(3), serving) });
  return Object.freeze({ disc, layer, counted: true });
}

export { parseLlc };
