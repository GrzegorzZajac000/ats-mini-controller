// Ported from dbdexter-dev/meteor_decode (MIT licence) protocol/mcu.c, protocol/mcu.h, parser/mcu_parser.c, parser/mcu_parser.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript over a byte array and an offset; the strip is one flat array (block b, row y, column x at b·64 + y·8 + x); the coefficients start zeroed, so a block the Huffman decoder never reached decodes as flat mid-grey instead of leftover memory; `len` is the whole segment, header included.
//
// An LRPT image packet's MCU segment: MCU id (1 byte), scan header
// (2), segment header (3, the quality factor last), then 14 Huffman-coded
// 8×8 blocks.

import { huffmanDecode, jpegDecode } from './jpeg.js';

export const MCU_PER_MPDU = 14;
/** Bytes in front of the Huffman data: MCU id, scan header, segment header. */
export const AVHRR_HEADER = 6;

export const avhrrSeq = (a, at) => a[at];
export const avhrrQuantTable = (a, at) => a[at + 1];
export const avhrrAcIdx = (a, at) => a[at + 2] & 0xf;
export const avhrrDcIdx = (a, at) => a[at + 2] >> 4;
export const avhrrQ = (a, at) => a[at + 5];

const coeffs = new Int16Array(MCU_PER_MPDU * 64);

/**
 * Decodes the 14 blocks of the segment at `bytes[at]` (`len` bytes) into
 * `strip` (14 · 64 grey values). Returns 0, or 1 when the quality factor is 0.
 */
export function avhrrDecode(strip, bytes, at, len) {
  // The quantisation table byte is unused by Meteor-M2 (the port's note).
  const q = avhrrQ(bytes, at);
  if (!q) return 1;
  coeffs.fill(0);
  if (huffmanDecode(coeffs, bytes, at + AVHRR_HEADER, MCU_PER_MPDU, len - AVHRR_HEADER)) return 1;
  for (let i = 0; i < MCU_PER_MPDU; i++) jpegDecode(strip, i * 64, 8, coeffs, i * 64, q);
  return 0;
}
