// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The PHY's protocol constants: the nine SYNC patterns, the
// burst geometry, the small block codes of the Slot Type, EMB and TACT
// (generator rows in BO-1 form: an n-bit integer whose MSB is codeword bit
// 0), and the blanking sets. Decoding is a syndrome table over every
// error pattern within the code's radius, by fec/blockCode.js.

import { createBlockCode } from '../fec/blockCode.js';

export const SYMBOL_RATE = 4_800;
export const BURST_SYMBOLS = 132;
export const BURST_BITS = 264;
export const SLOT_SYMBOLS = 144;
export const CACH_SYMBOLS = 12;
export const SYNC_SYMBOLS = 24;
/** Symbol index of a burst's first SYNC symbol (burst start = sync start − 54). */
export const SYNC_AT_SYMBOL = 54;

/** The nine searched SYNC patterns, hex as in the specification (first bit = MSB of the first digit). */
export const SYNC_HEX = Object.freeze({
  bsVoice: '755FD7DF75F7',
  bsData: 'DFF57D75DF5D',
  msVoice: '7F7D5DD57DFD',
  msData: 'D5D7F77FD757',
  msRc: '77D55F7DFD77',
  ts1Voice: '5D577F7757FF',
  ts1Data: 'F7FDD5DDFD55',
  ts2Voice: '7DFFD5F55D5F',
  ts2Data: 'D7557F5FF7F5',
  reserved: 'DD7FF5D757DD',
});

/** The pattern names in search order; `reserved` is the complement of `msRc` (an inverted MS RC burst). */
export const SYNC_NAMES = Object.freeze(Object.keys(SYNC_HEX));

/** Pattern name → what polarity inversion turns it into (voice and data of one family swap; msRc and reserved swap). */
export const INVERTED_NAME = Object.freeze({
  bsVoice: 'bsData', bsData: 'bsVoice',
  msVoice: 'msData', msData: 'msVoice',
  ts1Voice: 'ts1Data', ts1Data: 'ts1Voice',
  ts2Voice: 'ts2Data', ts2Data: 'ts2Voice',
  msRc: 'reserved', reserved: 'msRc',
});

/** Dibit (bit 1 first) → symbol: 01 → +3, 00 → +1, 10 → −1, 11 → −3. */
export function dibitToSymbol(b1, b0) {
  if (b1 === 0) return b0 === 1 ? 3 : 1;
  return b0 === 1 ? -3 : -1;
}

/** Symbol (±1, ±3) → [bit 1, bit 0]. */
export function symbolToDibit(sym) {
  if (sym === 3) return [0, 1];
  if (sym === 1) return [0, 0];
  if (sym === -1) return [1, 0];
  return [1, 1];
}

/** A hex string → its bits, first bit first. */
export function hexToBits(hex) {
  const bits = new Uint8Array(hex.length * 4);
  for (let i = 0; i < hex.length; i++) {
    const v = parseInt(hex[i], 16);
    for (let b = 0; b < 4; b++) bits[i * 4 + b] = (v >> (3 - b)) & 1;
  }
  return bits;
}

/** A pattern as ±1 symbols (the ternary form the SYNC search uses), 24 of them. */
export function syncSymbols(name) {
  const bits = hexToBits(SYNC_HEX[name]);
  const out = new Int8Array(SYNC_SYMBOLS);
  for (let s = 0; s < SYNC_SYMBOLS; s++) out[s] = dibitToSymbol(bits[2 * s], bits[2 * s + 1]) > 0 ? 1 : -1;
  return out;
}

// ---- The small block codes -------------------------------

/** Generator rows, BO-1 (row 0 first). */
export const GENERATORS = Object.freeze({
  golay208: Object.freeze([0x803DA, 0x40D99, 0x206CD, 0x10367, 0x08DC6, 0x04A97, 0x0293E, 0x018EB]),
  qr1676: Object.freeze([0x804F, 0x411E, 0x21B7, 0x11E2, 0x09C9, 0x04E5, 0x0273]),
  hamming743: Object.freeze([0x45, 0x27, 0x16, 0x0B]),
  // The BPTC, embedded-LC and Short-LC row codes.
  hamming1511: Object.freeze([0x4009, 0x200D, 0x100F, 0x080E, 0x0407, 0x020A, 0x0105, 0x008B, 0x004C, 0x0026, 0x0013]),
  hamming139: Object.freeze([0x100F, 0x080E, 0x0407, 0x020A, 0x0105, 0x008B, 0x004C, 0x0026, 0x0013]),
  hamming1611: Object.freeze([0x8013, 0x401A, 0x201F, 0x101C, 0x080E, 0x0415, 0x020B, 0x0116, 0x0099, 0x004D, 0x0027]),
  hamming1712: Object.freeze([0x1001B, 0x0801F, 0x0401D, 0x0201C, 0x0100E, 0x00807, 0x00411, 0x0021A, 0x0010D, 0x00094, 0x0004A, 0x00025]),
});

// decode(word) → { ok, data, word, corrected }: the nearest codeword within the radius, else ok = false (detected).
export const GOLAY_20_8 = createBlockCode({ n: 20, k: 8, generator: Uint32Array.from(GENERATORS.golay208), radius: 3 });
export const QR_16_7 = createBlockCode({ n: 16, k: 7, generator: Uint32Array.from(GENERATORS.qr1676), radius: 2 });
export const HAMMING_7_4 = createBlockCode({ n: 7, k: 4, generator: Uint32Array.from(GENERATORS.hamming743), radius: 1 });
export const HAMMING_15_11 = createBlockCode({ n: 15, k: 11, generator: Uint32Array.from(GENERATORS.hamming1511), radius: 1 });
export const HAMMING_13_9 = createBlockCode({ n: 13, k: 9, generator: Uint32Array.from(GENERATORS.hamming139), radius: 1 });
export const HAMMING_16_11 = createBlockCode({ n: 16, k: 11, generator: Uint32Array.from(GENERATORS.hamming1611), radius: 1 });
export const HAMMING_17_12 = createBlockCode({ n: 17, k: 12, generator: Uint32Array.from(GENERATORS.hamming1712), radius: 1 });

/** bits[from .. from+len) as one integer, first bit = MSB. */
export function bitsToInt(bits, from, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | bits[from + i];
  return v >>> 0;
}

// ---- Burst bit map and the blanking sets ---------------

/** Data Types whose 196 info bits are blanked (narrowed once rate ¾ and rate 1 were decoded): PI Header, Rate ½, Unified Single Block. Rate ¾ (8) and Rate 1 (10) are decoded through trellis.js and judged by their CRCs, so they stay readable. */
export const BLANKED_DATA_TYPES = Object.freeze([0, 7, 11]);

/** Zero bits[from, to). */
function blank(bits, from, to) {
  bits.fill(0, from, to);
}

/** Voice bursts: VS(215…0) all, and for burst F the 32 embedded bits too. */
export function blankVoice(bits, superframe) {
  blank(bits, 0, 108);
  blank(bits, 156, 264);
  if (superframe === 'F') blank(bits, 116, 148);
}

/** Data bursts of a protected or user-data type: the 196 info bits. */
export function blankDataInfo(bits) {
  blank(bits, 0, 98);
  blank(bits, 166, 264);
}
