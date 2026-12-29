// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The TETRA test signals: a
// second reading of the TETRA clean-room specification.
// It imports NOTHING from src/sdr/decoders/** (every code below has its own
// encoder, written from the generator rows, maps and worked examples of
// the specification). Layers: bits -> the RCPC mother code and its puncturing ->
// interleavers -> scrambler -> RM(30,14) and the FCS -> PDUs (ACCESS-ASSIGN,
// SYNC, D-SETUP) -> per-channel type-5 chains. IDs in examples are made up.

// --- small tools -----------------------------------------------------------
/** mulberry32. */
export function rng(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** `width` bits of a non-negative integer (any width; BigInt inside), MSB first. */
export function bitsOf(value, width) {
  let v = BigInt(value);
  const out = new Array(width);
  for (let i = width - 1; i >= 0; i--) {
    out[i] = Number(v & 1n);
    v >>= 1n;
  }
  return out;
}
/** Bits (MSB first) to an integer. Exact up to 2^53; use bitsToHex beyond that. */
export function bitsToInt(bits) {
  let v = 0;
  for (const b of bits) v = v * 2 + (b & 1);
  return v;
}
/** First bit = MSB of the first digit; the end is zero padded to a whole digit. */
export function bitsToHex(bits) {
  let s = '';
  for (let i = 0; i < bits.length; i += 4) {
    let d = 0;
    for (let j = 0; j < 4; j++) d = d * 2 + (bits[i + j] ?? 0);
    s += d.toString(16).toUpperCase();
  }
  return s;
}
/** Hex digits to bits, first digit's MSB first. */
export function hexToBits(hex) {
  const out = [];
  for (const ch of hex.replace(/\s+/g, '')) {
    const v = parseInt(ch, 16);
    for (let b = 3; b >= 0; b--) out.push((v >> b) & 1);
  }
  return out;
}
/** `n` pseudo-random bits. */
export function randomBits(n, seed = 1) {
  const r = rng(seed);
  return Array.from({ length: n }, () => (r() < 0.5 ? 0 : 1));
}

// --- the RCPC mother code ------------------------------
// V(4(k-1)+i) = XOR over j=0..4 of b2(k-j) & g[i][j], b2(k-j) = 0 for k <= j.
export const RCPC_G_ROWS = Object.freeze([
  [1, 1, 0, 0, 1], // G1(D) = 1 + D + D^4
  [1, 0, 1, 1, 1], // G2(D) = 1 + D^2 + D^3 + D^4
  [1, 1, 1, 0, 1], // G3(D) = 1 + D + D^2 + D^4
  [1, 1, 0, 1, 1], // G4(D) = 1 + D + D^3 + D^4
]);
export const RCPC_K = 5;
export const RCPC_TAILS = 4;

/** Type-2 bits (with the 4 zero tail bits already appended) -> mother-code bits, G1..G4 order. */
export function rcpcEncode(type2) {
  const out = [];
  for (let k = 1; k <= type2.length; k++) {
    for (let i = 0; i < 4; i++) {
      let v = 0;
      for (let j = 0; j < 5; j++) v ^= ((k - j >= 1 ? type2[k - 1 - j] & 1 : 0) & RCPC_G_ROWS[i][j]);
      out.push(v);
    }
  }
  return out;
}

// --- puncturing ---------------------------------------
// Per 8 mother-code outputs (2 input bits) the kept 1-based positions are P;
// the TCH rates slip one extra keep per `every` type-3 outputs:
// i = j + (j-1) div every.
const PUNCTURE = Object.freeze({
  '2/3': Object.freeze({ t: 3, p: Object.freeze([1, 2, 5]), every: Infinity }),
  '1/3': Object.freeze({ t: 6, p: Object.freeze([1, 2, 3, 5, 6, 7]), every: Infinity }),
  '292/432': Object.freeze({ t: 3, p: Object.freeze([1, 2, 5]), every: 65 }),
  '148/432': Object.freeze({ t: 6, p: Object.freeze([1, 2, 3, 5, 6, 7]), every: 35 }),
});
export const PUNCTURE_RATES = Object.freeze(Object.keys(PUNCTURE));

/** 1 at kept mother-code positions, 0 at punctured ones (`motherLen` a multiple of 4). */
export function punctureKeep(rate, motherLen) {
  const spec = PUNCTURE[rate];
  if (!spec) throw new Error(`tetra puncture: unknown rate ${rate}`);
  if (!Number.isInteger(motherLen) || motherLen <= 0 || motherLen % 4 !== 0) {
    throw new Error('tetra puncture: motherLen must be a positive multiple of 4');
  }
  const keep = new Array(motherLen).fill(0);
  const { t, p, every } = spec;
  for (let j = 0; ; j++) {
    const i = Number.isFinite(every) ? j + Math.floor(j / every) : j;
    const k = 8 * Math.floor(i / t) + (p[i % t] - 1);
    if (k >= motherLen) break;
    keep[k] = 1;
  }
  return keep;
}
/** Mother-code bits -> type-3 bits at `rate`. */
export function punctureBits(mother, rate) {
  const keep = punctureKeep(rate, mother.length);
  return mother.filter((_, k) => keep[k]);
}

// --- interleaving ----------------------------------------
// b4(k) = b3(i) with k = 1 + ((a*i) mod K), i = 1 .. K. AACH has none.
export const INTERLEAVERS = Object.freeze({
  bsch: Object.freeze({ k: 120, a: 11 }),
  schHd: Object.freeze({ k: 216, a: 101 }),
  schF: Object.freeze({ k: 432, a: 103 }),
});
function checkInterleaver(bits, { k, a }) {
  if (!Number.isInteger(k) || !Number.isInteger(a) || bits.length !== k) {
    throw new Error('tetra interleave: bits must hold exactly K bits');
  }
}
/** Type-3 to type-4. */
export function interleave(bits3, { k, a }) {
  checkInterleaver(bits3, { k, a });
  const out = new Array(k);
  for (let j = 0; j < k; j++) out[(a * (j + 1)) % k] = bits3[j] & 1;
  return out;
}
/** Type-4 to type-3, the inverse map. */
export function deinterleave(bits4, { k, a }) {
  checkInterleaver(bits4, { k, a });
  const out = new Array(k);
  for (let j = 0; j < k; j++) out[j] = bits4[(a * (j + 1)) % k] & 1;
  return out;
}

// --- scrambling -------------------------------------------
// p(k) = XOR of p(k-i) over the taps, p(-31) = p(-30) = 1,
// p(-29..0) = e(30)..e(1). b5(k) = b4(k) + p(k), so the same bits descramble.
export const SCRAMBLER_TAPS = Object.freeze([1, 2, 4, 5, 7, 8, 10, 11, 12, 16, 22, 23, 26, 32]);
/** The all-zero extended colour code: the BSCH predefined scrambling. */
export const BSCH_E = Object.freeze(new Array(30).fill(0));

/** The scrambling sequence p(1..length) for the 30-bit extended colour code `e` (e(1) first). */
export function scramblingBits(e30, length) {
  if (!Array.isArray(e30) && !(e30 instanceof Uint8Array)) throw new Error('tetra scrambler: e must hold 30 bits');
  if (e30.length !== 30) throw new Error('tetra scrambler: e must hold 30 bits');
  if (!Number.isInteger(length) || length < 0) throw new Error('tetra scrambler: length must be a non-negative integer');
  const p = new Array(32 + length).fill(0);
  p[0] = 1;
  p[1] = 1;
  for (let m = -29; m <= 0; m++) p[m + 31] = e30[-m] & 1;
  for (let k = 1; k <= length; k++) {
    let v = 0;
    for (const u of SCRAMBLER_TAPS) v ^= p[(k - u) + 31];
    p[k + 31] = v;
  }
  return p.slice(32);
}
/** Scramble (or descramble) type-4 bits with the sequence for `e`. */
export function scramble(bits4, e30 = BSCH_E) {
  const p = scramblingBits(Array.from(e30), bits4.length);
  return bits4.map((b, i) => (b ^ p[i]) & 1);
}

// --- the shortened RM(30,14) code ---------------------------
// Systematic G = [I14 | P] with the 14x16 P of [392-2 8.13]; codeword = data
// then 16 parity bits. Used only by the AACH. Rows re-read from
// the rendered EN 300 392-2 V3.8.1 p. 130 (the spec's text copy had seven
// rows shifted).
const RM_P = Object.freeze([
  '1001101101100000',
  '0010110111100000',
  '1111110000100000',
  '1110000000111100',
  '1001100000111010',
  '0101010000110110',
  '0010110000101110',
  '1111111111011111',
  '1000001100111001',
  '0100001010110101',
  '0010000110101101',
  '0001001001110011',
  '0000100101101011',
  '0000010011100111',
]);
/** The 16 parity bits of a 14-bit data integer, MSB first. */
export function rmParity(data14) {
  if (!Number.isInteger(data14) || data14 < 0 || data14 >= 1 << 14) throw new Error('tetra RM: data must be 14 bits');
  let parity = 0;
  for (let j = 0; j < 14; j++) {
    if ((data14 >> (13 - j)) & 1) parity ^= parseInt(RM_P[j], 2);
  }
  return bitsOf(parity, 16);
}
/** The 30-bit codeword of a 14-bit data integer, as an integer (MSB = first-sent bit). */
export function rmEncode(data14) {
  return data14 * 2 ** 16 + bitsToInt(rmParity(data14));
}
/** The 30 codeword bits of 14 data bits. */
export function rmEncodeBits(dataBits14) {
  if (dataBits14.length !== 14) throw new Error('tetra RM: data must be 14 bits');
  return [...dataBits14.map(b => b & 1), ...rmParity(bitsToInt(dataBits14))];
}

// --- the (K1+16) block code / CRC-16 ----------------------
// G(X) = X^16 + X^12 + X^5 + 1. The [392-2 8.14-8.18] preset term
// X^{K1}*SUM(X^i) is not a plain register init, so this runs the textbook
// route the check pins: flip the first 16 info bits, serial-divide from
// zero, complement the remainder. The check value is the ascending
// presentation both worked numbers pin (bit-reversed vs the MSB-first core).
export const TETRA_CRC_POLY = 0x1021;
/** MSB-first serial division by G(X) from the zero register. */
export function crcDivide(bits) {
  let reg = 0;
  for (const bit of bits) {
    const feed = ((reg >> 15) & 1) ^ (bit & 1);
    reg = (reg << 1) & 0xffff;
    if (feed) reg ^= TETRA_CRC_POLY;
  }
  return reg >>> 0;
}
/** The 16 FCS bits of K1 info bits, as an integer in the ascending presentation. */
export function tetraFcs(info) {
  if (info.length < 16) throw new Error('tetra FCS: info must hold at least 16 bits');
  const fed = Array.from(info, b => b & 1);
  for (let i = 0; i < 16; i++) fed[i] ^= 1;
  const msb = crcDivide(fed) ^ 0xffff;
  let out = 0;
  for (let i = 0; i < 16; i++) out |= ((msb >> i) & 1) << (15 - i);
  return out >>> 0;
}
/** Info bits + the 16 FCS bits (f(15) first on air = the integer's bits LSB-first). */
export function withFcs(info) {
  const fcs = tetraFcs(info);
  return [...Array.from(info, b => b & 1), ...Array.from({ length: 16 }, (_, i) => (fcs >> i) & 1)];
}
/** Whether an info + 16-FCS-bit block passes its check (recompute and compare). */
export function tetraCheckFcs(block) {
  if (!Array.isArray(block) && !(block instanceof Uint8Array)) return false;
  if (block.length < 17) return false;
  const info = Array.from(block.slice(0, block.length - 16));
  const fcs = Array.from(block.slice(block.length - 16));
  const want = tetraFcs(info);
  for (let i = 0; i < 16; i++) if (((want >> i) & 1) !== (fcs[i] & 1)) return false;
  return true;
}

// --- the PDUs ------------------------------------------------------------------
// Field maps of the AACH, SYNC + D-MLE-SYNC
// and D-SETUP. Values below are the specs' made-up numbers.

// ACCESS-ASSIGN on the AACH: header (2) + field 1 (6) + field 2 (6).
export function aachBits({ header = 0, field1 = 0b000011, field2 = 0b000010 } = {}) {
  return [...bitsOf(header, 2), ...bitsOf(field1, 6), ...bitsOf(field2, 6)];
}

// SYNC: the 60-bit BSCH type-1 block = 31 header bits then the
// 29-bit D-MLE-SYNC (MCC 10 + MNC 14 + neighbour-broadcast 2 + cell-load 2 +
// late-entry 1). Defaults are the worked numbers (MCC 0x90, MNC 1);
// the hex vector 0x304082004800039 is binding.
export function syncInfoBits({
  sys = 0b0011, colour = 0b000001, tn = 0, fn = 1, mn = 1, sharing = 0b00,
  tsRes = 0, dtx = 0, f18ext = 0, reserved = 0,
  mcc = 0x90, mnc = 1, nbBroadcast = 0b11, cellLoad = 0b00, lateEntry = 1,
} = {}) {
  return [
    ...bitsOf(sys, 4), ...bitsOf(colour, 6), ...bitsOf(tn, 2), ...bitsOf(fn, 5),
    ...bitsOf(mn, 6), ...bitsOf(sharing, 2), ...bitsOf(tsRes, 3), ...bitsOf(dtx, 1),
    ...bitsOf(f18ext, 1), ...bitsOf(reserved, 1),
    ...bitsOf(mcc, 10), ...bitsOf(mnc, 14), ...bitsOf(nbBroadcast, 2),
    ...bitsOf(cellLoad, 2), ...bitsOf(lateEntry, 1),
  ];
}

// D-SETUP (table 14.15): PDU type (5) + call id (14) +
// time-out (4) + hook (1) + simplex/duplex (1) + basic service (8) + grant
// (2) + TX permission (1) + priority (4) + O-bit. With `callingSsi` (or a
// notification / temporary address) the O-bit is 1 and the three type-2
// elements follow annex E.1.1, each behind its own P-bit: notification
// indicator (6), temporary address (24), calling party type identifier (2)
// + the calling SSI (24, CPTI 01) [+ extension 24, CPTI 10]. The
// first version wrote a single P-bit before the CPTI.
export function dSetupBits({
  callId = 1, timeout = 0b0010, hook = 0, simplex = 0, basicService = 0,
  grant = 0b00, txPerm = 1, priority = 0b0010, callingSsi = null, cpti = 0b01,
  callingExt = 0, notification = null, tempAddress = null,
} = {}) {
  const head = [
    ...bitsOf(0b00111, 5), ...bitsOf(callId, 14), ...bitsOf(timeout, 4),
    ...bitsOf(hook, 1), ...bitsOf(simplex, 1), ...bitsOf(basicService, 8),
    ...bitsOf(grant, 2), ...bitsOf(txPerm, 1), ...bitsOf(priority, 4),
  ];
  if (callingSsi === null && notification === null && tempAddress === null) return [...head, 0];
  const out = [...head, 1];
  out.push(...(notification === null ? [0] : [1, ...bitsOf(notification, 6)]));
  out.push(...(tempAddress === null ? [0] : [1, ...bitsOf(tempAddress, 24)]));
  if (callingSsi === null) out.push(0);
  else {
    out.push(1, ...bitsOf(cpti, 2), ...bitsOf(callingSsi, 24));
    if (cpti === 0b10) out.push(...bitsOf(callingExt, 24));
  }
  // No type-3/4 elements: the closing M-bit 0 (annex E.1.1 note 2).
  out.push(0);
  return out;
}

// --- layer-2/3 wrappers (from EN 300 392-2 V3.8.1) ------------------

// SYSINFO, the 124-bit π/4 broadcast PDU (table 21.65): MAC PDU type 10,
// broadcast type 00, main carrier (12), band (4), offset (2), duplex (3),
// reverse (1), common SCCHs (2), MS_TXPWR_MAX_CELL (3), RXLEV_ACCESS_MIN
// (4), ACCESS_PARAMETER (4), RADIO_DOWNLINK_TIMEOUT (4), hyperframe/CCK
// flag (1), hyperframe or CCK id (16), optional field flag (2), optional
// field (20), D-MLE-SYSINFO (LA 14, subscriber class 16, BS service
// details 12; table 18.19). `enc` sets the air interface encryption
// service, the 11th of the 12 BS service details (table 18.26).
export function sysinfoBits({
  main = 3660, band = 3, offset = 0, duplex = 0, reverse = 0, scch = 1, txPower = 4,
  rxLevMin = 6, accessParam = 9, radioTimeout = 7, cipherFlag = 0, hyper = 0xabcd,
  optionalFlag = 0b10, optional = 0, la = 0x1a2b, subClass = 0xffff, bsServices = null, enc = false,
  macType = 0b10, broadcastType = 0b00,
} = {}) {
  const services = bsServices ?? (0b110001110000 | (enc ? 0b10 : 0));
  return [
    ...bitsOf(macType, 2), ...bitsOf(broadcastType, 2), ...bitsOf(main, 12), ...bitsOf(band, 4),
    ...bitsOf(offset, 2), ...bitsOf(duplex, 3), ...bitsOf(reverse, 1), ...bitsOf(scch, 2),
    ...bitsOf(txPower, 3), ...bitsOf(rxLevMin, 4), ...bitsOf(accessParam, 4), ...bitsOf(radioTimeout, 4),
    ...bitsOf(cipherFlag, 1), ...bitsOf(hyper, 16), ...bitsOf(optionalFlag, 2), ...bitsOf(optional, 20),
    ...bitsOf(la, 14), ...bitsOf(subClass, 16), ...bitsOf(services, 12),
  ];
}

const MAC_ADDR_BITS = Object.freeze([0, 24, 10, 24, 24, 34, 30, 34]);

// Fill bits (23.4.2.2): a 1 after the data, then zeros up to `toBits`.
function withFill(bits, toBits) {
  if (bits.length >= toBits) return bits;
  return [...bits, 1, ...new Array(toBits - bits.length - 1).fill(0)];
}

// MAC-RESOURCE (table 21.55, π/4): type 00, fill bit, position of grant,
// encryption mode (2), random access flag, length indication (6), address
// type (3), address, power control flag (+4), slot granting flag (+8),
// channel allocation flag (+ `chanAlloc` bits), TM-SDU. The length
// indication is the PDU length in octets (Y2 = 1, table 21.98); a TM-SDU
// that does not fill the last octet gets fill bits and the fill flag.
// `lengthInd` 0b111111 starts fragmentation (the PDU then runs to the end
// of the block: pass `blockBits` to fill it).
export function macResourceBits({
  addrType = 1, address = 0x123456, encMode = 0, grantPos = 0, ra = 0,
  power = null, slotGrant = null, chanAlloc = null, tmsdu = [], lengthInd = null, blockBits = null,
} = {}) {
  const tail = [
    ...bitsOf(addrType, 3), ...bitsOf(address, MAC_ADDR_BITS[addrType]),
    ...(power === null ? [0] : [1, ...bitsOf(power, 4)]),
    ...(slotGrant === null ? [0] : [1, ...bitsOf(slotGrant, 8)]),
    ...(chanAlloc === null ? [0] : [1, ...chanAlloc]),
    ...tmsdu,
  ];
  const head = fill => [0, 0, fill, grantPos & 1, ...bitsOf(encMode, 2), ra & 1];
  if (lengthInd === 0b111111 || lengthInd === 0b111110) {
    const raw = [...head(0), ...bitsOf(lengthInd, 6), ...tail];
    if (blockBits === null || raw.length === blockBits) return raw;
    return [...head(1), ...bitsOf(lengthInd, 6), ...withFill(tail, blockBits - 13)];
  }
  const len = 13 + tail.length;
  const octets = lengthInd ?? Math.ceil(len / 8);
  const fill = octets * 8 > len ? 1 : 0;
  return [...head(fill), ...bitsOf(octets, 6), ...withFill(tail, octets * 8 - 13)];
}

// The null PDU (table 21.55: address type 000, 16 bits, length 2 octets).
export function macNullBits() {
  return [0, 0, 0, 0, 0, 0, 0, ...bitsOf(2, 6), 0, 0, 0];
}

// MAC-FRAG (table 21.57): 01, subtype 0, fill bit, TM-SDU fragment to the
// block end; with `blockBits` the rest is fill bits.
export function macFragBits(data, blockBits = null) {
  if (blockBits === null || 4 + data.length === blockBits) return [0, 1, 0, 0, ...data];
  return [0, 1, 0, 1, ...withFill(data, blockBits - 4)];
}

// MAC-END (table 21.59, π/4): 01, subtype 1, fill bit, position of grant,
// length indication (6, octets), slot granting flag (+8), channel
// allocation flag (+ bits), TM-SDU (+ fill bits to the octet).
export function macEndBits(data, { slotGrant = null, chanAlloc = null, grantPos = 0 } = {}) {
  const tail = [
    ...(slotGrant === null ? [0] : [1, ...bitsOf(slotGrant, 8)]),
    ...(chanAlloc === null ? [0] : [1, ...chanAlloc]),
    ...data,
  ];
  const len = 11 + tail.length;
  const octets = Math.ceil(len / 8);
  const fill = octets * 8 > len ? 1 : 0;
  return [0, 1, 1, fill, grantPos & 1, ...bitsOf(octets, 6), ...withFill(tail, octets * 8 - 11)];
}

// A non-augmented channel allocation element (table 21.87): allocation
// type 2, timeslot 4, up/downlink 2 (≠ 00), CLCH 1, cell change 1, carrier
// 12, extended numbering flag (+ band 4, offset 2, duplex 3, reverse 1),
// monitoring pattern 2 (+ frame-18 pattern 2 when 00).
export function chanAllocBits({ type = 0, ts = 0b1111, upDown = 0b11, carrier = 3661, ext = null, monitoring = 0, f18 = 0 } = {}) {
  return [
    ...bitsOf(type, 2), ...bitsOf(ts, 4), ...bitsOf(upDown, 2), 0, 0, ...bitsOf(carrier, 12),
    ...(ext === null ? [0] : [1, ...bitsOf(ext.band, 4), ...bitsOf(ext.offset, 2), ...bitsOf(ext.duplex, 3), ...bitsOf(ext.reverse, 1)]),
    ...bitsOf(monitoring, 2), ...(monitoring === 0 ? bitsOf(f18, 2) : []),
  ];
}

// LLC basic link (table 21.1): BL-DATA 0001 + N(S); BL-ADATA 0000 + N(R) +
// N(S); BL-UDATA 0010; with `fcs` the type gains 0100 and 32 opaque bits
// follow the TL-SDU (not a real FCS).
export function llcBits(tlsdu, { kind = 'data', ns = 0, nr = 0, fcs = false } = {}) {
  const base = { adata: 0b0000, data: 0b0001, udata: 0b0010, ack: 0b0011 }[kind];
  const head = [...bitsOf(base | (fcs ? 0b0100 : 0), 4)];
  if (kind === 'adata') head.push(nr & 1, ns & 1);
  else if (kind === 'data') head.push(ns & 1);
  else if (kind === 'ack') head.push(nr & 1);
  return [...head, ...tlsdu, ...(fcs ? new Array(32).fill(1) : [])];
}

// Neighbour cell information for CA (table 18.64 under annex E.2.1, table
// E.18): head 22 bits, O-bit, then per optional a P-bit and, when set, the
// element right after it.
const NEIGHBOUR_ORDER = Object.freeze([
  ['ext', 10], ['mcc', 10], ['mnc', 14], ['la', 14], ['maxPower', 3],
  ['minRx', 4], ['subClass', 16], ['bsServices', 12], ['timeshare', 5], ['frameOffset', 6],
]);
export function neighbourBits({ cellId = 3, reselectTypes = 1, sync = 1, load = 0, main = 3661, opts = {} } = {}) {
  const head = [...bitsOf(cellId, 5), ...bitsOf(reselectTypes, 2), sync & 1, ...bitsOf(load, 2), ...bitsOf(main, 12)];
  const any = NEIGHBOUR_ORDER.some(([name]) => opts[name] !== undefined);
  if (!any) return [...head, 0];
  return [...head, 1, ...NEIGHBOUR_ORDER.flatMap(([name, len]) => (opts[name] === undefined ? [0] : [1, ...bitsOf(opts[name], len)]))];
}

// D-NWRK-BROADCAST (table 18.2, table E.18): type 010, cell re-select
// parameters (16), cell load (2), O-bit, P-bit + network time (48), P-bit +
// neighbour count (3), the neighbour elements.
export function nwrkBroadcastBits({ reselect = 0xabcd, cellLoad = 1, time = null, neighbours = [] } = {}) {
  const head = [0, 1, 0, ...bitsOf(reselect, 16), ...bitsOf(cellLoad, 2)];
  if (time === null && neighbours.length === 0) return [...head, 0];
  return [
    ...head, 1,
    ...(time === null ? [0] : [1, ...bitsOf(time, 48)]),
    ...(neighbours.length === 0 ? [0] : [1, ...bitsOf(neighbours.length, 3), ...neighbours.flat()]),
  ];
}

// D-LOCATION UPDATE ACCEPT (table 16.11, annex E.1.1): type 0101, accept
// type (3), O-bit; with `subClass` the O-bit is 1, the five type-2 P-bits
// (SSI, address extension, subscriber class, energy saving, SCCH) follow
// with the subscriber class only, then the closing M-bit 0.
export function mmAcceptBits({ acceptType = 1, subClass = null } = {}) {
  const head = [0, 1, 0, 1, ...bitsOf(acceptType, 3)];
  if (subClass === null) return [...head, 0];
  return [...head, 1, 0, 0, 1, ...bitsOf(subClass, 16), 0, 0, 0];
}

// MLE: the protocol discriminator (table 18.87) before a layer-3 PDU.
export const mleBits = (disc, pdu) => [...bitsOf({ mm: 0b001, cmce: 0b010, sndcp: 0b100, mle: 0b101 }[disc], 3), ...pdu];

// --- per-channel coding chains -----------------------------------
// Info -> block code (+ 4 zero tails) -> RCPC -> puncture -> interleave ->
// scramble. TCH rows are blanked and never built; the two TCH
// puncture formulae live in punctureKeep only.
const chain = (info, { k1, rate, channel, e = BSCH_E }) => {
  if (info.length !== k1) throw new Error(`tetra chain: ${channel} needs ${k1} info bits`);
  const type2 = [...withFcs(info), 0, 0, 0, 0];
  const type3 = punctureBits(rcpcEncode(type2), rate);
  return scramble(interleave(type3, INTERLEAVERS[channel]), Array.from(e));
};
/** BSCH: 60 info bits -> 120 scrambled type-5 bits. */
export function bschChain(info60, e = BSCH_E) {
  return chain(info60, { k1: 60, rate: '2/3', channel: 'bsch', e });
}
/** SCH/HD, BNCH, STCH: 124 info bits -> 216 scrambled type-5 bits. */
export function schHdChain(info124, e = BSCH_E) {
  return chain(info124, { k1: 124, rate: '2/3', channel: 'schHd', e });
}
/** SCH/F: 268 info bits -> 432 scrambled type-5 bits. */
export function schFChain(info268, e = BSCH_E) {
  return chain(info268, { k1: 268, rate: '2/3', channel: 'schF', e });
}
/** AACH: 14 info bits -> RM(30,14) -> 30 scrambled bits (no interleave). */
export function aachChain(info14, e = BSCH_E) {
  if (info14.length !== 14) throw new Error('tetra chain: aach needs 14 info bits');
  return scramble(rmEncodeBits(Array.from(info14, b => b & 1)), Array.from(e));
}
