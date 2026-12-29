// FT4 protocol constants, ported from kgoba/ft8_lib (MIT licence)
// ft8/constants.h and ft8/constants.c — the four 4×4 Costas sync groups,
// the 2-bit Gray map and the 77-bit XOR scramble sequence (tables
// originally from WSJT-X, shipped by ft8_lib under MIT).
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C arrays
// rewritten as frozen JS arrays; the LDPC, CRC and message tables are
// FT8's, imported from src/decoders/ft8/ unchanged.

export const FT4_ND = 87; // data symbols
export const FT4_NR = 2; // ramp symbols (beginning + end)
export const FT4_NN = 105; // total channel symbols
export const FT4_LENGTH_SYNC = 4; // length of each sync group
export const FT4_NUM_SYNC = 4; // number of sync groups
export const FT4_SYNC_OFFSET = 33; // offset between sync groups
export const FT4_SYMBOL_PERIOD = 0.048; // seconds
export const FT4_TONE_SPACING = 1 / FT4_SYMBOL_PERIOD; // 20.833 Hz
export const FT4_SLOT_TIME = 7.5; // seconds

export const FT4_COSTAS_PATTERN = Object.freeze([
  Object.freeze([0, 1, 3, 2]),
  Object.freeze([1, 0, 2, 3]),
  Object.freeze([2, 3, 1, 0]),
  Object.freeze([3, 2, 0, 1]),
]);

// Gray code map (FTx bits -> channel symbols)
export const FT4_GRAY_MAP = Object.freeze([0, 1, 3, 2]);

export const FT4_XOR_SEQUENCE = Object.freeze([
  0x4a, 0x5e, 0x89, 0xb4, 0xb0, 0x8a, 0x79, 0x55, 0xbe, 0x28,
]);
