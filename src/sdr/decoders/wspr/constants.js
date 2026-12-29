// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// WSPR-2 facts: the signal, the code and the sync vector.

/** Tone spacing and symbol length: 12000/8192 Hz, 8192/12000 s. */
export const WSPR_TONE_HZ = 12_000 / 8_192;
export const WSPR_SYMBOL_S = 8_192 / 12_000;
export const WSPR_SYMBOLS = 162;
/** The slot and the nominal start inside it (1 s after the even minute). */
export const WSPR_SLOT_MS = 120_000;
export const WSPR_START_S = 1;
/** Rate ½, K = 32. */
export const WSPR_POLY = Object.freeze([0xf2d05351, 0xe4613c47]);
export const WSPR_INFO_BITS = 50;
export const WSPR_CODED_BITS = 81;
/** The largest callsign value of message type 1. */
export const WSPR_MAX_N = 262_177_560;
/** The locator value's range (RR99 … AA00). */
export const WSPR_M1_RANGE = Object.freeze([179, 32_220]);

/** The 162-bit sync vector (sync bit = the symbol's LSB). */
export const WSPR_SYNC = Uint8Array.from(
  '110000001000111000100101111000000010010100000010110011010001101000011010101010010010110001101010001000001001001110110011010001110000010100110000000110101100011000',
  c => c.charCodeAt(0) - 48,
);

/** The interleave order: ORDER[P] = J, the symbol position that code bit P lands in. */
export const WSPR_ORDER = (() => {
  const out = new Uint8Array(WSPR_SYMBOLS);
  let p = 0;
  for (let i = 0; i < 256 && p < WSPR_SYMBOLS; i++) {
    let j = 0;
    for (let b = 0; b < 8; b++) j |= ((i >> b) & 1) << (7 - b);
    if (j < WSPR_SYMBOLS) out[p++] = j;
  }
  return out;
})();
