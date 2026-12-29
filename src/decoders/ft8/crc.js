// FT8 CRC-14, ported from kgoba/ft8_lib ft8/crc.c (MIT licence).
// Pure functions — no browser deps.

import { FT8_CRC_POLYNOMIAL, FT8_CRC_WIDTH } from './constants.js';

const TOPBIT = 1 << (FT8_CRC_WIDTH - 1);

/**
 * Compute the 14-bit CRC of the first numBits bits of a byte array (MSB first).
 * @param {Uint8Array} message Byte sequence
 * @param {number} numBits Number of bits to include
 * @returns {number} 14-bit CRC value
 */
export function computeCrc(message, numBits) {
  let remainder = 0;
  let idxByte = 0;
  for (let idxBit = 0; idxBit < numBits; idxBit++) {
    if (idxBit % 8 === 0) {
      remainder ^= message[idxByte] << (FT8_CRC_WIDTH - 8);
      idxByte++;
    }
    if (remainder & TOPBIT) {
      remainder = ((remainder << 1) ^ FT8_CRC_POLYNOMIAL) & 0x3fff;
    } else {
      remainder = (remainder << 1) & 0x3fff;
    }
  }
  return remainder;
}

/**
 * Extract the CRC stored in a 91-bit payload+CRC array (12 bytes).
 * @param {Uint8Array} a91 Payload with CRC
 * @returns {number} 14-bit CRC value
 */
export function extractCrc(a91) {
  return ((a91[9] & 0x07) << 11) | (a91[10] << 3) | (a91[11] >> 5);
}

/**
 * Append the CRC to a 77-bit payload, producing the 91-bit a91 array.
 * @param {Uint8Array} payload 10 bytes holding 77 payload bits
 * @returns {Uint8Array} 12 bytes holding 77 bits payload + 14 bits CRC
 */
export function addCrc(payload) {
  const a91 = new Uint8Array(12);
  a91.set(payload.subarray(0, 10), 0);
  a91[9] &= 0xf8;
  a91[10] = 0;
  // CRC of the message zero-extended from 77 to 82 bits
  const checksum = computeCrc(a91, 96 - 14);
  a91[9] |= checksum >> 11;
  a91[10] = (checksum >> 3) & 0xff;
  a91[11] = (checksum << 5) & 0xff;
  return a91;
}
