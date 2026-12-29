// App code (not a port). The DMR test signals: a second reading of the
// DMR clean-room specification, plus the DMR Tier I clean-room specification
// (the rate-3/4 trellis, rate-1 framing, CRC-32/CRC-9, Tier I trains). It
// imports NOTHING from src/sdr/decoders/** (every code below has its own
// encoder, written from the generator rows and worked examples of the specification).
// Layers: bits -> codes (BO-1 integers) -> BPTC / embedded / Short LC ->
// PDUs (Full LC, CSBK, data headers) -> 264-bit bursts -> composed symbol
// timelines (repeater outbound, bursts trains) -> 4FSK IQ with an offset,
// clock error, noise in 12.5 kHz and polarity. IDs in examples are made up.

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

/** `width` bits of a non-negative integer (any width up to 52), MSB first. */
export function bitsOf(value, width) {
  const out = new Array(width);
  let v = value;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = v % 2;
    v = Math.floor(v / 2);
  }
  return out;
}
export function bitsToInt(bits) {
  let v = 0;
  for (const b of bits) v = v * 2 + b;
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
export function hexToBits(hex) {
  const out = [];
  for (const ch of hex.replace(/\s+/g, '')) {
    const v = parseInt(ch, 16);
    for (let b = 3; b >= 0; b--) out.push((v >> b) & 1);
  }
  return out;
}
export const octetsToBits = octets => octets.flatMap(o => bitsOf(o, 8));
export function bitsToOctets(bits) {
  const out = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bitsToInt(bits.slice(i, i + 8)));
  return out;
}
export const hexOctets = hex => bitsToOctets(hexToBits(hex));
export const octetsHex = octets => octets.map(o => o.toString(16).toUpperCase().padStart(2, '0')).join('');
const xorBits = (a, b) => a.map((v, i) => v ^ b[i]);

// --- the block codes (rows are BO-1 integers) -------------
const rowsOf = (hex, n) => hex.split(/\s+/).map(h => parseInt(h, 16)).map(v => ({ v, n }));
export const BLOCK_CODES = Object.freeze({
  golay208: { n: 20, k: 8, radius: 3, dmin: 8, rows: '803DA 40D99 206CD 10367 08DC6 04A97 0293E 018EB' },
  qr1676: { n: 16, k: 7, radius: 2, dmin: 6, rows: '804F 411E 21B7 11E2 09C9 04E5 0273' },
  ham1712: { n: 17, k: 12, radius: 1, dmin: 3, rows: '1001B 0801F 0401D 0201C 0100E 00807 00411 0021A 0010D 00094 0004A 00025' },
  ham1511: { n: 15, k: 11, radius: 1, dmin: 3, rows: '4009 200D 100F 080E 0407 020A 0105 008B 004C 0026 0013' },
  ham139: { n: 13, k: 9, radius: 1, dmin: 3, rows: '100F 080E 0407 020A 0105 008B 004C 0026 0013' },
  ham1611: { n: 16, k: 11, radius: 1, dmin: 4, rows: '8013 401A 201F 101C 080E 0415 020B 0116 0099 004D 0027' },
  ham74: { n: 7, k: 4, radius: 1, dmin: 3, rows: '45 27 16 0B' },
});
const ROW_INTS = Object.fromEntries(Object.entries(BLOCK_CODES).map(([name, c]) => [name, rowsOf(c.rows, c.n).map(r => r.v)]));

/** The codeword (an n-bit integer, MSB = first bit sent) of a k-bit data integer. */
export function blockEncode(name, data) {
  const { k } = BLOCK_CODES[name];
  const rows = ROW_INTS[name];
  let word = 0;
  for (let j = 0; j < k; j++) if ((data >> (k - 1 - j)) & 1) word ^= rows[j];
  return word;
}
/** bits in, bits out (the codeword). */
export function blockEncodeBits(name, dataBits) {
  const { n, k } = BLOCK_CODES[name];
  return bitsOf(blockEncode(name, bitsToInt(dataBits.slice(0, k))), n);
}
/** Every codeword of a code (for the exhaustive checks). */
export function allCodewords(name) {
  const { k } = BLOCK_CODES[name];
  const out = new Array(1 << k);
  for (let d = 0; d < 1 << k; d++) out[d] = blockEncode(name, d);
  return out;
}

// --- CRCs, checksum, Reed-Solomon ---------------------
/** MSB-first CRC of `bits`: poly without its x^width term, init, xorOut. */
export function crc(bits, { width, poly, init = 0, xorOut = 0 }) {
  let reg = init;
  const top = 2 ** (width - 1);
  const mask = 2 ** width;
  for (const bit of bits) {
    const feed = (Math.floor(reg / top) & 1) ^ bit;
    reg = (reg * 2) % mask;
    if (feed) reg = (reg ^ poly) >>> 0;
  }
  return (reg ^ xorOut) >>> 0;
}
export const crcCcitt = bits => crc(bits, { width: 16, poly: 0x1021, init: 0, xorOut: 0xffff });
export const crc8 = bits => crc(bits, { width: 8, poly: 0x07, init: 0, xorOut: 0 });
/** The Data Type masks. */
export const MASKS = Object.freeze({ pi: 0x6969, csbk: 0xa5a5, mbc: 0xaaaa, dataHeader: 0xcccc, usbd: 0x3333, voiceLcHeader: 0x969696, terminatorLc: 0x999999 });
/** The 5-bit embedded LC checksum: (sum of the nine octets) mod 31. */
export const lcChecksum = octets => octets.slice(0, 9).reduce((a, b) => a + b, 0) % 31;

// GF(2^8), x^8+x^4+x^3+x^2+1; g(x) = x^3 + 0E x^2 + 38 x + 40.
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
export const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
/** The three RS(12,9) parity octets p2 p1 p0 of nine LC octets (unmasked). */
export function rs129Parity(octets9) {
  const g = [0x0e, 0x38, 0x40];
  const reg = [0, 0, 0];
  for (const o of octets9) {
    const fb = o ^ reg[0];
    reg[0] = reg[1] ^ gfMul(fb, g[0]);
    reg[1] = reg[2] ^ gfMul(fb, g[1]);
    reg[2] = gfMul(fb, g[2]);
  }
  return reg;
}
/** Evaluates a 12-octet word at alpha^i (zero = a codeword: syndromes at alpha, alpha^2, alpha^3). */
export function rs129Syndromes(octets12) {
  return [1, 2, 3].map(i => {
    let s = 0;
    for (const o of octets12) s = gfMul(s, EXP[i]) ^ o;
    return s;
  });
}

// --- BPTC(196,96) ------------------------------------------------
/** The linear index i = 1 + 15 r + c of matrix cell (r, c). */
export const bptcIndex = (r, c) => 1 + 15 * r + c;
/** Transmit position of linear index i: p = (181 i) mod 196. */
export const bptcPosition = i => (181 * i) % 196;
/** The cells of the 96 info bits I(95)..I(0), in message order. */
export const BPTC_INFO_CELLS = (() => {
  const cells = [];
  for (let r = 0; r < 9; r++) for (let c = r === 0 ? 3 : 0; c <= 10; c++) cells.push([r, c]);
  return cells;
})();
/** 96 info bits (message order) -> the 13 x 15 matrix. */
export function bptcMatrix(info96) {
  const m = Array.from({ length: 13 }, () => new Array(15).fill(0));
  BPTC_INFO_CELLS.forEach(([r, c], j) => { m[r][c] = info96[j]; });
  for (let r = 0; r < 9; r++) m[r] = blockEncodeBits('ham1511', m[r].slice(0, 11));
  for (let c = 0; c < 15; c++) {
    const col = blockEncodeBits('ham139', m.slice(0, 9).map(row => row[c]));
    for (let r = 9; r < 13; r++) m[r][c] = col[r];
  }
  return m;
}
/** 96 info bits -> the 196 transmit bits. */
export function bptcEncode(info96) {
  const m = bptcMatrix(info96);
  const tx = new Array(196).fill(0);
  for (let r = 0; r < 13; r++) for (let c = 0; c < 15; c++) tx[bptcPosition(bptcIndex(r, c))] = m[r][c];
  tx[bptcPosition(0)] = 0; // R(3)
  return tx;
}

// --- embedded LC and Short LC --------------------------
/** nine LC octets -> the four 32-bit fragments (bursts B, C, D, E). */
export function embeddedLcFragments(octets9) {
  const lc = octetsToBits(octets9);
  const cs = bitsOf(lcChecksum(octets9), 5);
  const rows = [];
  rows.push(lc.slice(0, 11), lc.slice(11, 22));
  for (let r = 2; r < 7; r++) rows.push([...lc.slice(22 + 10 * (r - 2), 32 + 10 * (r - 2)), cs[r - 2]]);
  const m = rows.map(row => blockEncodeBits('ham1611', row));
  m.push(m[0].map((_, c) => m.reduce((a, row) => a ^ row[c], 0)));
  const tx = [];
  for (let c = 0; c < 16; c++) for (let r = 0; r < 8; r++) tx.push(m[r][c]);
  return [0, 1, 2, 3].map(i => tx.slice(32 * i, 32 * i + 32));
}
/** A 28-bit Short LC -> four 17-bit CACH payloads. */
export function shortLcPayloads(slc28) {
  const info = [...slc28, ...bitsOf(crc8(slc28), 8)];
  const rows = [0, 1, 2].map(r => blockEncodeBits('ham1712', info.slice(12 * r, 12 * r + 12)));
  rows.push(rows[0].map((_, c) => rows[0][c] ^ rows[1][c] ^ rows[2][c]));
  const tx = [];
  for (let c = 0; c < 17; c++) for (let r = 0; r < 4; r++) tx.push(rows[r][c]);
  return [0, 1, 2, 3].map(i => tx.slice(17 * i, 17 * i + 17));
}
export const CACH_LCSS = Object.freeze([1, 3, 3, 2]);
export const EMBEDDED_LCSS = Object.freeze([1, 3, 3, 2]);
/** The Short LC PDUs the specification lists. */
export function shortLc({ slco = 0, data24 = 0 } = {}) { return [...bitsOf(slco, 4), ...bitsOf(data24, 24)]; }
/** C_SYS_Parms (slco 2) / P_SYS_Parms (slco 3): MODEL(2) NET+SITE(12) Reg-or-PayloadType(1) Common_Slot_Counter(9). */
export function sysParmsShortLc({ tier3Control = true, model = 0, netSite = 0x02a, flag = 0, counter = 0 } = {}) {
  return shortLc({ slco: tier3Control ? 2 : 3, data24: model * 2 ** 22 + netSite * 2 ** 10 + flag * 2 ** 9 + counter });
}
/** Activity Update (slco 1). */
export function activityShortLc({ ts1 = 0, ts2 = 0, hash1 = 0, hash2 = 0 } = {}) {
  return shortLc({ slco: 1, data24: ts1 * 2 ** 20 + ts2 * 2 ** 16 + hash1 * 2 ** 8 + hash2 });
}
/** The 8-bit hash of a 24-bit ID: CRC-8 over its bits. */
export const addressHash = id => crc8(bitsOf(id, 24));

// --- the PDUs --------------------------------------------------------------
/** Service Options: Emergency b7, Privacy b6, Broadcast b3, OVCM b2, Priority b1..0. */
export function serviceOptions({ emergency = false, privacy = false, broadcast = false, ovcm = false, priority = 0 } = {}) {
  return (emergency ? 0x80 : 0) | (privacy ? 0x40 : 0) | (broadcast ? 0x08 : 0) | (ovcm ? 0x04 : 0) | (priority & 3);
}
function tailFill(octets, from, seed) {
  if (seed === undefined || seed === null) return octets;
  const r = rng(seed);
  return octets.map((o, i) => (i >= from ? Math.floor(r() * 256) : o));
}
/**
 * The nine octets of a Full LC. Group voice (flco 0) and unit-to-unit (flco 3)
 * carry Service Options, target, source. `tailSeed` replaces the octets after
 * the privacy stop point (after octet 0 when pf = 1; after octet 1
 * when fid != 0) by seeded bytes, so a test can change only those.
 */
export function fullLc({ flco = 0, fid = 0, pf = 0, so = 0, dst = 9, src = 0x12d687, data = null, tailSeed } = {}) {
  const o = data
    ? [(pf << 7) | flco, fid, ...data]
    : [(pf << 7) | flco, fid, so, (dst >> 16) & 255, (dst >> 8) & 255, dst & 255, (src >> 16) & 255, (src >> 8) & 255, src & 255];
  if (pf === 1) return tailFill(o, 1, tailSeed);
  if (fid !== 0) return tailFill(o, 2, tailSeed);
  return o;
}
/** Talker Alias header / blocks and GPS Info (counted-only LCs): flco 4..8 with seeded data. */
export function countedOnlyLc({ flco, seed = 1 }) {
  const r = rng(seed);
  return [flco, 0, ...Array.from({ length: 7 }, () => Math.floor(r() * 256))];
}
/** Full LC + masked RS parity: the 12 octets inside a Voice LC Header (dt 1) or Terminator (dt 2). */
export function lcWithRs(octets9, { dt = 1 } = {}) {
  const mask = dt === 1 ? MASKS.voiceLcHeader : MASKS.terminatorLc;
  const p = rs129Parity(octets9);
  const m = [(mask >> 16) & 255, (mask >> 8) & 255, mask & 255];
  return [...octets9, p[0] ^ m[0], p[1] ^ m[1], p[2] ^ m[2]];
}
/** Appends a masked CRC-CCITT to 10 octets. */
export function withCcittCrc(octets10, mask) {
  const c = crcCcitt(octetsToBits(octets10)) ^ mask;
  return [...octets10, c >> 8, c & 255];
}

const field24 = v => [(v >> 16) & 255, (v >> 8) & 255, v & 255];
/** Packs [name, width] fields MSB first into `total` bits and returns the octets. */
function packFields(layout, values, total = 64) {
  const bits = [];
  for (const [name, width] of layout) bits.push(...bitsOf(values[name] ?? 0, width));
  if (bits.length !== total) throw new Error(`layout is ${bits.length} bits, not ${total}`);
  return bitsToOctets(bits);
}
const GRANT = [['lpcn', 12], ['lcn', 1], ['flag', 1], ['emergency', 1], ['offset', 1], ['target', 24], ['source', 24]];
/** CSBK opcode table: code (CSBKO) and the 64-bit data layout. */
export const CSBK_OPS = Object.freeze({
  // Tier II
  bsDwnAct: { code: 0x38, layout: [['reserved', 16], ['bsAddress', 24], ['source', 24]] },
  uuVReq: { code: 0x04, layout: [['so', 8], ['reserved', 8], ['target', 24], ['source', 24]] },
  uuAnsRsp: { code: 0x05, layout: [['so', 8], ['answer', 8], ['target', 24], ['source', 24]] },
  nack: { code: 0x26, layout: [['aif', 1], ['sourceType', 1], ['serviceType', 6], ['reason', 8], ['source', 24], ['target', 24]] },
  preCsbk: { code: 0x3d, layout: [['dataCsbk', 1], ['gi', 1], ['reserved', 6], ['cbf', 8], ['target', 24], ['source', 24]] },
  ct: { code: 0x07, layout: [['hi', 32], ['lo', 32]] },
  // Tier III
  cAloha: {
    code: 0x19,
    layout: [['reserved', 1], ['tsccas', 1], ['siteTsSync', 1], ['version', 3], ['offset', 1], ['activeConnection', 1], ['mask', 5], ['serviceFunction', 2], ['nrandWait', 4], ['reg', 1], ['backoff', 4], ['sysCode', 16], ['msAddress', 24]],
  },
  cBcast: { code: 0x28, layout: [['announcement', 5], ['parms1', 14], ['reg', 1], ['backoff', 4], ['sysCode', 16], ['parms2', 24]] },
  cMove: { code: 0x39, layout: [['r1', 9], ['mask', 5], ['r2', 5], ['reg', 1], ['backoff', 4], ['r3', 4], ['pcn', 12], ['msAddress', 24]] },
  pvGrant: { code: 0x30, layout: GRANT },
  tvGrant: { code: 0x31, layout: GRANT },
  btvGrant: { code: 0x32, layout: GRANT },
  pdGrant: { code: 0x33, layout: GRANT },
  pdGrantMulti: { code: 0x37, layout: GRANT },
  tdGrant: { code: 0x34, layout: GRANT },
  tdGrantMulti: { code: 0x38, layout: GRANT },
  pvGrantDx: { code: 0x35, layout: GRANT },
  pdGrantDx: { code: 0x36, layout: GRANT },
  pClear: { code: 0x2e, layout: [['pcn', 12], ['reserved', 3], ['gi', 1], ['target', 24], ['source', 24]] },
  pProtect: { code: 0x2f, layout: [['reserved', 12], ['kind', 3], ['gi', 1], ['target', 24], ['source', 24]] },
  // Counted-only opcodes: any 64 data bits.
  cAhoy: { code: 0x1c, layout: [['hi', 32], ['lo', 32]] },
  cAckd: { code: 0x20, layout: [['hi', 32], ['lo', 32]] },
  cRand: { code: 0x1f, layout: [['hi', 32], ['lo', 32]] },
  pMaint: { code: 0x2a, layout: [['hi', 32], ['lo', 32]] },
});
/**
 * The 12 octets of a CSBK (or MBC header with lb = 0): LB PF CSBKO, FID,
 * 64 data bits, CRC-CCITT masked A5A5 (AAAA for an MBC header). `op` is a key
 * of CSBK_OPS or a number (then `raw` holds the eight data octets).
 */
export function csbk({ op, fields = {}, raw = null, lb = 1, pf = 0, fid = 0, mbc = false, tailSeed } = {}) {
  const def = typeof op === 'string' ? CSBK_OPS[op] : { code: op };
  if (!def) throw new Error(`unknown CSBK op ${op}`);
  const data = raw ?? (def.layout ? packFields(def.layout, fields) : new Array(8).fill(0));
  let head = [(lb << 7) | (pf << 6) | def.code, fid, ...data];
  if (pf === 1) head = tailFill(head, 1, tailSeed);
  else if (fid !== 0) head = tailFill(head, 2, tailSeed);
  return withCcittCrc(head, mbc ? MASKS.mbc : MASKS.csbk);
}
/** A C_SYScode: MODEL(2) then NET and SITE by model, then PAR(2). */
export const SYS_CODE_WIDTHS = Object.freeze([[9, 3], [7, 5], [4, 8], [2, 10]]);
export function sysCode({ model = 0, net = 0, site = 0, par = 3 } = {}) {
  const [, sb] = SYS_CODE_WIDTHS[model];
  return (model << 14) | (net << (sb + 2)) | (site << 2) | (par & 3);
}

/**
 * The 12 octets of a data header. Common layout for dpf 0, 2, 3, 13, 14:
 * octet 0 = G/I, A, two type bits, DPF; octet 1 = SAP(4) + four type bits; 2-4 dst; 5-7 src;
 * 8-9 type specific (`o8`, `o9`, or `bf` for octet 8 bits 6..0). dpf 15 (P_HEAD): octet 0 = SAP(4) DPF(4),
 * octet 1 = MFID, then `tailSeed` (or `extra`) fills octets 2-9.
 */
export function dataHeader({ dpf = 2, gi = 0, a = 0, t2 = 0, sap = 4, t4 = 0, dst = 9, src = 0x12d687, bf = 0, o8 = null, o9 = 0, mfid = 0x10, tailSeed, extra = null } = {}) {
  let o;
  if (dpf === 15) {
    o = [(sap << 4) | 15, mfid, ...(extra ?? new Array(8).fill(0))];
    o = tailFill(o, 2, tailSeed);
  } else {
    o = [(gi << 7) | (a << 6) | ((t2 & 3) << 4) | dpf, (sap << 4) | (t4 & 15), ...field24(dst), ...field24(src), o8 ?? (bf & 0x7f), o9];
  }
  return withCcittCrc(o, MASKS.dataHeader);
}

// --- bursts ---------------------------------------------------
export const SYNC_HEX = Object.freeze({
  bsVoice: '755FD7DF75F7', bsData: 'DFF57D75DF5D', msVoice: '7F7D5DD57DFD', msData: 'D5D7F77FD757', msRc: '77D55F7DFD77',
  ts1Voice: '5D577F7757FF', ts1Data: 'F7FDD5DDFD55', ts2Voice: '7DFFD5F55D5F', ts2Data: 'D7557F5FF7F5', reserved: 'DD7FF5D757DD',
});
export const SYNC_NAMES = Object.freeze(Object.keys(SYNC_HEX).filter(n => n !== 'reserved'));
export const SYNC_BITS = Object.freeze(Object.fromEntries(Object.entries(SYNC_HEX).map(([k, v]) => [k, hexToBits(v)])));
/** The data/voice twin of a sync name ("bsVoice" <-> "bsData"). */
export const syncTwin = name => (name.endsWith('Voice') ? name.replace('Voice', 'Data') : name.endsWith('Data') ? name.replace('Data', 'Voice') : name);

export const BURST_BITS = 264;
export const BURST_SYMBOLS = 132;
export const SLOT_SYMBOLS = 144;
/** Slot Type: CC(4) DT(4) + Golay(20,8) parity. */
export const slotType = (cc, dt) => bitsOf(blockEncode('golay208', (cc << 4) | dt), 20);
/** EMB: CC(4) PI(1) LCSS(2) + QR(16,7,6) parity (16 bits). */
export const emb = (cc, pi, lcss) => bitsOf(blockEncode('qr1676', (cc << 3) | (pi << 2) | lcss), 16);
/** TACT: AT TC LCSS(2) + Hamming(7,4) (7 bits). */
export const tact = (at, tc, lcss) => bitsOf(blockEncode('ham74', (at << 3) | (tc << 2) | lcss), 7);
/** CACH (24 bits): the interleave AT P16 P15 P14 TC P13 ... */
export function cachBits({ at = 0, tc = 0, lcss = 1, payload17 }) {
  const t = tact(at, tc, lcss); // AT TC LS1 LS0 H2 H1 H0
  const p = payload17; // P16..P0 as p[0]..p[16]
  const [AT, TC, LS1, LS0, H2, H1, H0] = t;
  return [AT, p[0], p[1], p[2], TC, p[3], p[4], p[5], LS1, p[6], p[7], p[8], LS0, p[9], H2, p[10], p[11], p[12], H1, p[13], p[14], p[15], H0, p[16]];
}

function placeCentre(bits, centre48) { for (let i = 0; i < 48; i++) bits[108 + i] = centre48[i]; }
function embCentre(cc, pi, lcss, embedded32) {
  const e = emb(cc, pi, lcss);
  return [...e.slice(0, 8), ...embedded32, ...e.slice(8)];
}
/**
 * A data / control burst: 196 info bits (BPTC transmit order, or any 196 bits), Slot Type,
 * and either a SYNC name or an RC centre (`rc` = 32 bits, with `pi` and `lcss`).
 */
export function dataBurst({ cc = 1, dt, info196, sync = 'bsData', rc = null, pi = 0, lcss = 0 }) {
  const bits = new Array(BURST_BITS).fill(0);
  for (let i = 0; i < 98; i++) { bits[i] = info196[i]; bits[166 + i] = info196[98 + i]; }
  const st = slotType(cc, dt);
  for (let i = 0; i < 10; i++) { bits[98 + i] = st[i]; bits[156 + i] = st[10 + i]; }
  placeCentre(bits, rc ? embCentre(cc, pi, lcss, rc) : SYNC_BITS[sync]);
  return bits;
}
/** A voice burst: 216 payload bits (positions 0-107, 156-263) and a SYNC or EMB + 32 embedded bits. */
export function voiceBurst({ cc = 1, payload216, sync = null, pi = 0, lcss = 0, embedded32 = null }) {
  const bits = new Array(BURST_BITS).fill(0);
  for (let i = 0; i < 108; i++) { bits[i] = payload216[i]; bits[156 + i] = payload216[108 + i]; }
  placeCentre(bits, sync ? SYNC_BITS[sync] : embCentre(cc, pi, lcss, embedded32 ?? new Array(32).fill(0)));
  return bits;
}
/** A standalone MS RC burst (the SYNC alone, no payload). */
export function rcBurst() { const b = new Array(BURST_BITS).fill(0); placeCentre(b, SYNC_BITS.msRc); return b; }

export function randomBits(n, seed) { const r = rng(seed); return Array.from({ length: n }, () => (r() < 0.5 ? 0 : 1)); }

// Positions the PHY blanks: the test's levers.
const range = (a, b) => Array.from({ length: b - a }, (_, i) => a + i);
export const BLANK_VOICE = Object.freeze([...range(0, 108), ...range(156, 264)]);
export const BLANK_BURST_F_EMBEDDED = Object.freeze(range(116, 148));
export const BLANK_DATA_INFO = Object.freeze([...range(0, 98), ...range(166, 264)]);
export const BLANKED_DATA_TYPES = Object.freeze([0, 7, 8, 10, 11]);
/** The blanked positions of a burst described by `meta` ({ kind, letter, dt }). */
export function blankedPositions(meta) {
  if (meta.kind === 'voice') return meta.letter === 'F' ? [...BLANK_VOICE, ...BLANK_BURST_F_EMBEDDED] : [...BLANK_VOICE];
  if (meta.kind === 'data' && BLANKED_DATA_TYPES.includes(meta.dt)) return [...BLANK_DATA_INFO];
  return [];
}
/**
 * A copy of `bits` with the blanked positions changed: every one inverted (no seed), or replaced
 * by seeded random bits (with a seed; about half differ).
 */
export function flipBlanked(bits, meta, seed) {
  const out = bits.slice();
  const r = seed === undefined ? null : rng(seed);
  for (const p of blankedPositions(meta)) out[p] = r ? (r() < 0.5 ? 0 : 1) : out[p] ^ 1;
  return out;
}

// --- bursts of the PDUs ----------------------------------------------------
const metaOf = (kind, cc, extra = {}) => ({ kind, cc, ...extra });
export function lcDataBurst({ cc = 1, octets9, dt = 1, sync = 'bsData' }) {
  const info = bptcEncode(octetsToBits(lcWithRs(octets9, { dt })));
  return { bits: dataBurst({ cc, dt, info196: info, sync }), meta: metaOf('data', cc, { dt, sync, pdu: dt === 1 ? 'voiceLcHeader' : 'terminatorLc' }) };
}
export function csbkBurst({ cc = 1, octets12, dt = 3, sync = 'bsData' }) {
  return { bits: dataBurst({ cc, dt, info196: bptcEncode(octetsToBits(octets12)), sync }), meta: metaOf('data', cc, { dt, sync, pdu: dt === 4 ? 'mbcHeader' : 'csbk' }) };
}
export function dataHeaderBurst({ cc = 1, octets12, sync = 'bsData' }) {
  return { bits: dataBurst({ cc, dt: 6, info196: bptcEncode(octetsToBits(octets12)), sync }), meta: metaOf('data', cc, { dt: 6, sync, pdu: 'dataHeader' }) };
}
/** PI Header (dt 0): seeded info bits, never meaningful (blanked by the PHY). */
export function piHeaderBurst({ cc = 1, seed = 1, sync = 'bsData' }) {
  return { bits: dataBurst({ cc, dt: 0, info196: bptcEncode(randomBits(96, seed)), sync }), meta: metaOf('data', cc, { dt: 0, sync, pdu: 'piHeader' }) };
}
/** dt 7 / 8 / 10 / 11 payload bursts with seeded info (dt 8 and 10 are not BPTC: any 196 bits). */
export function payloadBurst({ cc = 1, dt, seed = 1, sync = 'bsData' }) {
  const info = dt === 7 || dt === 11 ? bptcEncode(dt === 11 ? octetsToBits(withCcittCrc(bitsToOctets(randomBits(80, seed)), MASKS.usbd)) : randomBits(96, seed)) : randomBits(196, seed);
  return { bits: dataBurst({ cc, dt, info196: info, sync }), meta: metaOf('data', cc, { dt, sync, pdu: 'payload' }) };
}
export function idleBurst({ cc = 1, sync = 'bsData' } = {}) {
  return { bits: dataBurst({ cc, dt: 9, info196: bptcEncode(new Array(96).fill(0)), sync }), meta: metaOf('data', cc, { dt: 9, sync, pdu: 'idle' }) };
}
/** dt 5, MBC continuation: seeded 96 bits. */
export function mbcContinuationBurst({ cc = 1, seed = 1, sync = 'bsData' } = {}) {
  return { bits: dataBurst({ cc, dt: 5, info196: bptcEncode(randomBits(96, seed)), sync }), meta: metaOf('data', cc, { dt: 5, sync, pdu: 'mbcContinuation' }) };
}
/** A data burst whose centre carries RC (EMB + 32 bits) instead of a SYNC. */
export function dataBurstWithRc({ cc = 1, dt = 9, info96 = new Array(96).fill(0), rc, pi = 0, lcss = 0 }) {
  return { bits: dataBurst({ cc, dt, info196: bptcEncode(info96), rc, pi, lcss }), meta: metaOf('data', cc, { dt, pdu: 'dataWithRc', rc: true }) };
}

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
/**
 * One voice superframe, bursts A..F. Burst A has the voice SYNC; B..E carry the embedded LC
 * (LCSS 01 11 11 10) when `lcOctets` is given, else LCSS 00 and a null embedded field;
 * F carries `fMode`: 'null' (zeros), 'rc' (seeded 32 bits, PI = 1) or 'seed' (seeded bits, PI 0).
 * `payloadSeed` and `fSeed` set only the blanked positions, so two superframes that differ in
 * them differ in nothing else.
 */
export function voiceSuperframe({ cc = 1, sync = 'bsVoice', lcOctets = null, payloadSeed = 1, fSeed = 1, fMode = 'null', pi = 0, nonLcSeed = null }) {
  const frags = lcOctets ? embeddedLcFragments(lcOctets) : null;
  return LETTERS.map((letter, i) => {
    const payload216 = randomBits(216, payloadSeed * 8 + i);
    let burst;
    if (i === 0) burst = voiceBurst({ cc, payload216, sync });
    else if (i < 5) {
      if (nonLcSeed !== null) burst = voiceBurst({ cc, payload216, pi, lcss: 0, embedded32: randomBits(32, nonLcSeed * 8 + i) });
      else if (frags) burst = voiceBurst({ cc, payload216, pi, lcss: EMBEDDED_LCSS[i - 1], embedded32: frags[i - 1] });
      else burst = voiceBurst({ cc, payload216, pi, lcss: 0 });
    } else {
      const f = fMode === 'null' ? new Array(32).fill(0) : randomBits(32, fSeed);
      burst = voiceBurst({ cc, payload216, pi: fMode === 'rc' ? 1 : pi, lcss: 0, embedded32: f });
    }
    return { bits: burst, meta: metaOf('voice', cc, { letter, sync: i === 0 ? sync : null }) };
  });
}

/**
 * A voice call as a list of bursts: [PI header] [Voice LC Header] superframes... [Terminator].
 * `sync` is the family ('bs' | 'ms' | 'ts1' | 'ts2'). `lc` is the nine LC octets (default: group voice,
 * talkgroup 9, source 1234567). An encrypted call is `lc: fullLc({ so: serviceOptions({ privacy: true }) })`.
 */
export function voiceCall({
  cc = 1, family = 'bs', lc = fullLc(), superframes = 2, header = true, terminator = true, piHeader = false,
  embeddedLc = true, payloadSeed = 1, fSeed = 1, fMode = 'null', piSeed = 7, pi = 0,
} = {}) {
  const dataSync = `${family}Data`;
  const voiceSync = `${family}Voice`;
  const out = [];
  if (header) out.push(lcDataBurst({ cc, octets9: lc, dt: 1, sync: dataSync }));
  if (piHeader) out.push(piHeaderBurst({ cc, seed: piSeed, sync: dataSync }));
  for (let s = 0; s < superframes; s++) {
    out.push(...voiceSuperframe({ cc, sync: voiceSync, lcOctets: embeddedLc ? lc : null, payloadSeed: payloadSeed + s, fSeed: fSeed + s, fMode, pi }));
  }
  if (terminator) out.push(lcDataBurst({ cc, octets9: lc, dt: 2, sync: dataSync }));
  return out;
}

// --- timelines -------------------------------------------------------------
/** 264 bits -> 132 symbols (01 -> +3, 00 -> +1, 10 -> -1, 11 -> -3). */
export function bitsToSymbols(bits) {
  const out = new Int8Array(bits.length / 2);
  for (let s = 0; s < out.length; s++) out[s] = [1, 3, -1, -3][2 * bits[2 * s] + bits[2 * s + 1]];
  return out;
}
export const SYNC_SYMBOLS = Object.freeze(Object.fromEntries(Object.entries(SYNC_BITS).map(([k, v]) => [k, bitsToSymbols(v)])));

const asBurst = b => (b === null || b === undefined ? null : (Array.isArray(b) ? { bits: b, meta: {} } : b));

/**
 * A repeater's outbound channel: continuous slots of 144 symbols, each CACH (12 symbols)
 * then a burst (132). `slot1` / `slot2` are lists of bursts (null = an idle burst); slot n of the list is
 * frame n. The CACH carries the Short LC (default: the Null message) in four fragments, one a slot, and TACT
 * with TC alternating 0 (slot 1), 1 (slot 2). Returns { symbols, on, marks, length }.
 */
export function repeaterOutbound({ slot1 = [], slot2 = [], cc = 1, shortLcBits = shortLc(), at = 0, lead = 0, tail = 0, firstTc = 0 } = {}) {
  const frames = Math.max(slot1.length, slot2.length);
  const payloads = shortLcPayloads(shortLcBits);
  const total = lead + frames * 2 * SLOT_SYMBOLS + tail;
  const symbols = new Int8Array(total);
  const on = new Uint8Array(total).fill(0);
  const marks = [];
  let p = lead;
  on.fill(1, 0, total);
  for (let f = 0; f < frames; f++) {
    for (let s = 0; s < 2; s++) {
      const tc = (firstTc + s) % 2;
      const slotIndex = 2 * f + s;
      const item = asBurst((s === 0 ? slot1 : slot2)[f]) ?? idleBurst({ cc });
      const k = slotIndex % 4;
      const cach = cachBits({ at: typeof at === 'function' ? at(slotIndex) : at, tc, lcss: CACH_LCSS[k], payload17: payloads[k] });
      symbols.set(bitsToSymbols(cach), p);
      symbols.set(bitsToSymbols(item.bits), p + 12);
      marks.push({ slot: tc + 1, frame: f, slotIndex, cachStart: p, burstStart: p + 12, syncAt: p + 12 + 54, meta: item.meta, bits: item.bits });
      p += SLOT_SYMBOLS;
    }
  }
  return { symbols, on, marks, length: total, kind: 'repeater' };
}

/**
 * Bursts sent by a mobile or in direct mode: no CACH, 12 symbols of guard (carrier off) after each burst.
 * `pitch` 288 = one burst a frame (repeater inbound, direct mode), 144 = both slots (TDMA direct mode).
 * `bursts` is a list of bursts or null (a gap). `slotOf(i)` labels marks.
 */
export function burstTrain({ bursts, pitch = 288, lead = 24, tail = 24, jitterSymbols = 0, seed = 1 } = {}) {
  const r = rng(seed);
  const total = lead + bursts.length * pitch + tail;
  const symbols = new Int8Array(total);
  const on = new Uint8Array(total);
  const marks = [];
  bursts.forEach((b0, i) => {
    const b = asBurst(b0);
    if (!b) return;
    const start = lead + i * pitch + (jitterSymbols ? Math.round((r() - 0.5) * 2 * jitterSymbols) : 0);
    symbols.set(bitsToSymbols(b.bits), start);
    on.fill(1, start, start + BURST_SYMBOLS);
    marks.push({ slot: pitch === 144 ? (i % 2) + 1 : 1, index: i, burstStart: start, syncAt: start + 54, meta: b.meta, bits: b.bits });
  });
  return { symbols, on, marks, length: total, kind: 'train' };
}

// --- the 4FSK modulator ----------------------------------------------------
export const SYMBOL_RATE = 4800;
export const DEVIATION_STEP_HZ = 648; // 1944 / 3
export const DMR_RATE_HZ = 24_000;
export const SRRC_ALPHA = 0.2;
/** Root-raised-cosine pulse, T = 1, DC gain 1. */
export function srrc(x, alpha = SRRC_ALPHA) {
  if (x === 0) return 1 - alpha + (4 * alpha) / Math.PI;
  const sing = 1 / (4 * alpha);
  if (Math.abs(Math.abs(x) - sing) < 1e-9) {
    return (alpha / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
  }
  const num = Math.sin(Math.PI * x * (1 - alpha)) + 4 * alpha * x * Math.cos(Math.PI * x * (1 + alpha));
  return num / (Math.PI * x * (1 - (4 * alpha * x) ** 2));
}
const TABLE_RES = 64;
const SPAN = 8;
const PULSE = (() => {
  const t = new Float64Array(2 * SPAN * TABLE_RES + 2);
  for (let i = 0; i < t.length; i++) t[i] = srrc((i - SPAN * TABLE_RES) / TABLE_RES);
  return t;
})();
function pulse(x) {
  const u = (x + SPAN) * TABLE_RES;
  if (u <= 0 || u >= PULSE.length - 1) return 0;
  const i = Math.floor(u);
  const f = u - i;
  return PULSE[i] * (1 - f) + PULSE[i + 1] * f;
}
/** The receiver's matched filter taps at `rateHz` (unit DC gain, span 8 symbols each side). */
export function srrcTaps(rateHz, span = 4) {
  const half = Math.round((span * rateHz) / SYMBOL_RATE);
  const taps = new Float64Array(2 * half + 1);
  let sum = 0;
  for (let i = -half; i <= half; i++) { taps[i + half] = srrc((i * SYMBOL_RATE) / rateHz); sum += taps[i + half]; }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;
  return taps;
}

function gauss(r) { return Math.sqrt(-2 * Math.log(Math.max(1e-12, r()))) * Math.cos(2 * Math.PI * r()); }
/** Complex noise sigma (per component) for SNR in 12.5 kHz, signal power 1. */
export const noiseSigma = (snrDb, rateHz = DMR_RATE_HZ) => Math.sqrt(((10 ** (-snrDb / 10)) * rateHz) / 12_500 / 2);

/**
 * IQ at `rateHz` of a composed timeline. Options: offsetHz (carrier offset), offsetDriftHzPerS,
 * clockPpm, clockDriftPpmPerS (symbol clock error), snrDb (in 12.5 kHz; null = none), seed,
 * inverted (the discriminator sense flips), amplitude (default 1: unit power), seconds (padded
 * with noise or silence at the end), leadSeconds (silence before the first symbol).
 */
export function dmrIq(timeline, {
  rateHz = DMR_RATE_HZ, offsetHz = 0, offsetDriftHzPerS = 0, clockPpm = 0, clockDriftPpmPerS = 0, snrDb = null, seed = 1,
  inverted = false, amplitude = 1, leadSeconds = 0.02, tailSeconds = 0.02, seconds = null,
} = {}) {
  const { symbols, on } = timeline;
  const lead = Math.round(leadSeconds * rateHz);
  const body = Math.ceil(((symbols.length + 2 * SPAN) / SYMBOL_RATE) * rateHz * (1 + Math.abs(clockPpm) * 1e-6 + 1e-3));
  const n = seconds === null ? lead + body + Math.round(tailSeconds * rateHz) : Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const sign = inverted ? -1 : 1;
  let x = -SPAN; // symbol position of the current sample
  let phase = 0;
  const step = SYMBOL_RATE / rateHz;
  for (let i = lead; i < n; i++) {
    const tSec = (i - lead) / rateHz;
    x += step * (1 + (clockPpm + clockDriftPpmPerS * tSec) * 1e-6);
    const k0 = Math.max(0, Math.ceil(x - SPAN));
    const k1 = Math.min(symbols.length - 1, Math.floor(x + SPAN));
    let f = 0;
    for (let k = k0; k <= k1; k++) if (symbols[k] !== 0) f += symbols[k] * pulse(x - k);
    f *= DEVIATION_STEP_HZ * sign;
    // The carrier is on while the nearest symbols are on; linear one-symbol ramps.
    const kf = Math.floor(x);
    const fr = x - kf;
    const a0 = kf >= 0 && kf < on.length ? on[kf] : 0;
    const a1 = kf + 1 >= 0 && kf + 1 < on.length ? on[kf + 1] : 0;
    const amp = amplitude * (a0 * (1 - fr) + a1 * fr);
    phase += (2 * Math.PI * f) / rateHz;
    const off = 2 * Math.PI * (offsetHz * tSec + 0.5 * offsetDriftHzPerS * tSec * tSec);
    const ph = phase + off;
    I[i] = amp * Math.cos(ph);
    Q[i] = amp * Math.sin(ph);
  }
  if (snrDb !== null) addNoise(I, Q, noiseSigma(snrDb, rateHz), seed);
  return { I, Q, rateHz };
}
/** Adds white complex noise of the given per-component sigma, in place. */
export function addNoise(I, Q, sigma, seed = 1) {
  const r = rng(seed);
  for (let i = 0; i < I.length; i++) { I[i] += sigma * gauss(r); Q[i] += sigma * gauss(r); }
}
/** Noise only (the 10 minutes): `snrDb` fixes the level a unit carrier would have had. */
export function noiseIq({ seconds = 10, rateHz = DMR_RATE_HZ, snrDb = 12, seed = 1 } = {}) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  addNoise(I, Q, noiseSigma(snrDb, rateHz), seed);
  return { I, Q, rateHz };
}

/** Cuts IQ into blocks of `size` samples (copies). */
export function iqBlocks({ I, Q }, size = 4096) {
  const out = [];
  for (let at = 0; at < I.length; at += size) out.push({ I: I.slice(at, at + size), Q: Q.slice(at, at + size) });
  return out;
}

// --- inputs that must give zero bursts -------------------------------
/** NFM speech-like audio (a few swept tones with syllable gating) plus a CTCSS tone, 12.5 kHz channel. */
export function nfmSpeechCtcssIq({ seconds = 10, rateHz = DMR_RATE_HZ, ctcssHz = 88.5, snrDb = 25, seed = 1 } = {}) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const r = rng(seed);
  let phase = 0;
  let f1 = 300;
  let f2 = 1200;
  let gate = 1;
  for (let i = 0; i < n; i++) {
    const t = i / rateHz;
    if (i % Math.round(rateHz * 0.12) === 0) { f1 = 250 + 500 * r(); f2 = 900 + 1500 * r(); gate = r() < 0.2 ? 0.1 : 1; }
    const audio = gate * (0.5 * Math.sin(2 * Math.PI * f1 * t) + 0.3 * Math.sin(2 * Math.PI * f2 * t)) + 0.15 * Math.sin(2 * Math.PI * ctcssHz * t);
    phase += (2 * Math.PI * 2500 * audio) / rateHz;
    I[i] = Math.cos(phase);
    Q[i] = Math.sin(phase);
  }
  addNoise(I, Q, noiseSigma(snrDb, rateHz), seed + 1);
  return { I, Q, rateHz };
}
// --- rate-3/4 trellis, rate-1 framing, CRCs, Tier I trains ------------------
// (the DMR Tier I specification; own tables again, shared with no decoder).

/** The FSM table ([361-1 table B.7]): row = state, column = input tribit. */
export const TRELLIS_FSM = Object.freeze([
  [0, 8, 4, 12, 2, 10, 6, 14], [4, 12, 2, 10, 6, 14, 0, 8],
  [1, 9, 5, 13, 3, 11, 7, 15], [5, 13, 3, 11, 7, 15, 1, 9],
  [3, 11, 7, 15, 1, 9, 5, 13], [7, 15, 1, 9, 5, 13, 3, 11],
  [2, 10, 6, 14, 0, 8, 4, 12], [6, 14, 0, 8, 4, 12, 2, 10],
]);
/** Constellation → the 4 TX bits (dibit 0 then dibit 1, [361-1 table B.8]). */
export const TRELLIS_PTS = Object.freeze([
  [0, 0, 1, 0], [1, 0, 1, 0], [0, 1, 1, 1], [1, 1, 1, 1],
  [1, 1, 1, 0], [0, 1, 1, 0], [1, 0, 1, 1], [0, 0, 1, 1],
  [1, 1, 0, 1], [0, 1, 0, 1], [1, 0, 0, 0], [0, 0, 0, 0],
  [0, 0, 0, 1], [1, 0, 0, 1], [0, 1, 0, 0], [1, 1, 0, 0],
]);
/** The interleave ([361-1 table B.10]): TX position p carries encoder dibit enc[p]. */
export const TRELLIS_ENC = Object.freeze([
  0, 1, 8, 9, 16, 17, 24, 25, 32, 33, 40, 41, 48, 49, 56, 57, 64, 65, 72, 73, 80, 81, 88, 89, 96, 97,
  2, 3, 10, 11, 18, 19, 26, 27, 34, 35, 42, 43, 50, 51, 58, 59, 66, 67, 74, 75, 82, 83, 90, 91,
  4, 5, 12, 13, 20, 21, 28, 29, 36, 37, 44, 45, 52, 53, 60, 61, 68, 69, 76, 77, 84, 85, 92, 93,
  6, 7, 14, 15, 22, 23, 30, 31, 38, 39, 46, 47, 54, 55, 62, 63, 70, 71, 78, 79, 86, 87, 94, 95,
]);
/** The Data Type CRC masks over the confirmed-block CRC-9 ([361-1 B.3.12]). */
export const TRELLIS_MASKS = Object.freeze({ rate34: 0x1ff, rate1: 0x10f });

/** 18 octets → the 196 TX bits in transmit order (48 tribits + flush, then the interleave). */
export function trellisEncode(octets18) {
  const bits = octetsToBits(octets18);
  const tribits = [];
  for (let i = 0; i < bits.length; i += 3) tribits.push((bits[i] << 2) | (bits[i + 1] << 1) | bits[i + 2]);
  const enc = [];
  let state = 0;
  for (let i = 0; i <= 48; i++) {
    const input = i < 48 ? tribits[i] : 0;
    enc.push(...TRELLIS_PTS[TRELLIS_FSM[state][input]]);
    state = input;
  }
  const tx = new Array(196);
  for (let p = 0; p < 98; p++) {
    const e = TRELLIS_ENC[p] * 2;
    tx[2 * p] = enc[e];
    tx[2 * p + 1] = enc[e + 1];
  }
  return tx;
}

/** CRC-9 over data bits + 7 serial bits ([361-1 B.3.10]). */
export const crc9 = bits => crc(bits, { width: 9, poly: 0x059, init: 0, xorOut: 0x1ff });

/**
 * A confirmed block's octets: data + 9-bit CRC (masked) + 7-bit serial
 * (the spec's convention: check field ahead of the serial, sent last).
 */
export function confirmedBlock({ data, serial = 0, mask }) {
  const sBits = bitsOf(serial & 0x7f, 7);
  const sent = (crc9([...octetsToBits(data), ...sBits]) ^ mask) & 0x1ff;
  return [...data, (sent >> 1) & 255, ((sent & 1) << 7) | (serial & 0x7f)];
}

/** The on-air message CRC-32 of octets → 4 octets in storage order ([361-1 B.3.9]). */
export function dmrCrc32(octets) {
  const swapped = [];
  for (let i = 0; i < octets.length; i += 2) {
    if (i + 1 < octets.length) swapped.push(octets[i + 1] & 255, octets[i] & 255);
    else swapped.push(0, octets[i] & 255);
  }
  const r = crc(octetsToBits(swapped), { width: 32, poly: 0x04c11db7, init: 0, xorOut: 0 });
  return [r & 255, (r >> 8) & 255, (r >> 16) & 255, (r >>> 24) & 255];
}

/** 192 info bits → 196 TX bits (pads TX(3…0) are zero; the spec's convention, [361-1 B.2.5]). */
export function rate1Frame(info192) {
  const tx = new Array(196).fill(0);
  for (let i = 0; i < 192; i++) tx[i + 4] = info192[i] ? 1 : 0;
  return tx;
}

/**
 * A whole data message: header octets (DPF 2 unconfirmed / 3 confirmed) and
 * per-block octets (18/16 trellis, 24/22 rate-1) with serials, pads and the
 * message CRC-32 laid as [user][pads][crc] across bf blocks.
 */
export function dataMessage({ dpf = 2, gi = 0, dst = 77, src = 78, sap = 4, userOctets, coding = 'threeQuarter', serialStart = 0 }) {
  const confirmed = dpf === 3;
  const per = coding === 'threeQuarter' ? (confirmed ? 16 : 18) : (confirmed ? 22 : 24);
  const bf = Math.ceil((userOctets.length + 4) / per);
  const pads = bf * per - 4 - userOctets.length;
  const stream = [...userOctets, ...new Array(pads).fill(0), ...dmrCrc32([...userOctets, ...new Array(pads).fill(0)])];
  const mask = coding === 'threeQuarter' ? TRELLIS_MASKS.rate34 : TRELLIS_MASKS.rate1;
  const blocks = [];
  for (let b = 0; b < bf; b++) {
    const chunk = stream.slice(b * per, b * per + per);
    blocks.push(confirmed
      ? { octets: confirmedBlock({ data: chunk, serial: serialStart + b, mask }), serial: serialStart + b }
      : { octets: chunk, serial: null });
  }
  return {
    headerOctets12: dataHeader({ dpf, gi, dst, src, sap, bf }),
    blocks, bf, pads, confirmed, coding,
  };
}

/** A rate-3/4 data burst (dt 8) from 18 block octets. */
export function trellisBurst({ cc = 1, octets18, dt = 8, sync = 'msData' }) {
  return { bits: dataBurst({ cc, dt, info196: trellisEncode(octets18), sync }), meta: metaOf('data', cc, { dt, sync, pdu: 'trellis' }) };
}

/** A rate-1 data burst (dt 10) from 24 block octets (or 22 data octets + serial when confirmed). */
export function rate1Burst({ cc = 1, octets24 = null, data22 = null, serial = 0, confirmed = true, dt = 10, sync = 'msData' }) {
  const full = confirmed
    ? confirmedBlock({ data: data22, serial, mask: TRELLIS_MASKS.rate1 })
    : octets24;
  return { bits: dataBurst({ cc, dt, info196: rate1Frame(octetsToBits(full)), sync }), meta: metaOf('data', cc, { dt, sync, pdu: 'rate1' }) };
}

/** The bursts of a dataMessage: header first, then one burst per block (dt 8 trellis / dt 10 rate-1). */
export function dataMessageBursts(msg, { cc = 1, sync = 'msData' } = {}) {
  const dt = msg.coding === 'threeQuarter' ? 8 : 10;
  const out = [{ bits: dataBurst({ cc, dt: 6, info196: bptcEncode(octetsToBits(msg.headerOctets12)), sync }), meta: metaOf('data', cc, { dt: 6, sync, pdu: 'dataHeader' }) }];
  for (const b of msg.blocks) {
    out.push(msg.coding === 'threeQuarter'
      ? trellisBurst({ cc, octets18: b.octets, dt, sync })
      : rate1Burst({ cc, octets24: b.octets, confirmed: false, dt, sync }));
  }
  return out;
}

/**
 * A Tier I continuous-transmission channel: slots of
 * 144 symbols, each a CACH (AT = 1, TC alternating, Null Short LCs) then an
 * MS burst; identical traffic rides channel 1 and channel 2 one burst apart.
 * `chan1` / `chan2` are burst lists (frame n); the caller repeats a block on
 * both channels for the diversity copy.
 */
export function tier1Outbound({ chan1 = [], chan2 = [], cc = 1, shortLcBits = shortLc(), firstTc = 0 } = {}) {
  const frames = Math.max(chan1.length, chan2.length);
  const payloads = shortLcPayloads(shortLcBits);
  const total = frames * 2 * SLOT_SYMBOLS;
  const symbols = new Int8Array(total);
  const on = new Uint8Array(total).fill(1);
  const marks = [];
  let p = 0;
  for (let f = 0; f < frames; f++) {
    for (let s = 0; s < 2; s++) {
      const tc = (firstTc + s) % 2;
      const slotIndex = 2 * f + s;
      const item = asBurst((s === 0 ? chan1 : chan2)[f]) ?? idleBurst({ cc, sync: 'msData' });
      const k = slotIndex % 4;
      const cach = cachBits({ at: 1, tc, lcss: CACH_LCSS[k], payload17: payloads[k] });
      symbols.set(bitsToSymbols(cach), p);
      symbols.set(bitsToSymbols(item.bits), p + 12);
      marks.push({ slot: tc + 1, frame: f, slotIndex, cachStart: p, burstStart: p + 12, syncAt: p + 12 + 54, meta: item.meta, bits: item.bits });
      p += SLOT_SYMBOLS;
    }
  }
  return { symbols, on, marks, length: total, kind: 'tier1' };
}

/** 2FSK (POCSAG-like): random bits at 1200 baud, +-4.5 kHz, rectangular. */
export function fsk2Iq({ seconds = 10, rateHz = DMR_RATE_HZ, baud = 1200, shiftHz = 4500, snrDb = 25, seed = 1 } = {}) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const r = rng(seed);
  let phase = 0;
  let bit = 1;
  const per = rateHz / baud;
  for (let i = 0; i < n; i++) {
    if (i % Math.round(per) === 0) bit = r() < 0.5 ? 1 : -1;
    phase += (2 * Math.PI * shiftHz * bit) / rateHz;
    I[i] = Math.cos(phase);
    Q[i] = Math.sin(phase);
  }
  addNoise(I, Q, noiseSigma(snrDb, rateHz), seed + 1);
  return { I, Q, rateHz };
}
/** pi/4-DQPSK at 18 kbaud (TETRA-like) filtered by a 24 kHz capture: random dibits, root-raised-cosine alpha 0.35 by sinc interpolation. */
export function dqpskIq({ seconds = 10, rateHz = DMR_RATE_HZ, baud = 18_000, snrDb = 25, seed = 1 } = {}) {
  const n = Math.round(seconds * rateHz);
  const I = new Float32Array(n);
  const Q = new Float32Array(n);
  const r = rng(seed);
  const syms = Math.ceil((n / rateHz) * baud) + 20;
  const re = new Float64Array(syms);
  const im = new Float64Array(syms);
  let ph = 0;
  for (let s = 0; s < syms; s++) { ph += (Math.PI / 4) * [1, 3, -1, -3][Math.floor(r() * 4)]; re[s] = Math.cos(ph); im[s] = Math.sin(ph); }
  for (let i = 0; i < n; i++) {
    const x = (i / rateHz) * baud;
    const k0 = Math.max(0, Math.ceil(x - 6));
    const k1 = Math.min(syms - 1, Math.floor(x + 6));
    let a = 0;
    let b = 0;
    for (let k = k0; k <= k1; k++) { const h = srrc(x - k, 0.35); a += h * re[k]; b += h * im[k]; }
    I[i] = a;
    Q[i] = b;
  }
  addNoise(I, Q, noiseSigma(snrDb, rateHz), seed + 1);
  return { I, Q, rateHz };
}
