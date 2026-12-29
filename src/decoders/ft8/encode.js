// FT8 encoder: message text -> 79 channel symbols (tones 0-7).
// Ported from kgoba/ft8_lib ft8/encode.c (MIT licence).
// Used by the decoder tests for round-trip verification.

import { FT8_NN, FT8_COSTAS_PATTERN, FT8_GRAY_MAP } from './constants.js';
import { addCrc } from './crc.js';
import { encode174 } from './ldpc.js';
import { packMessage } from './message.js';

/**
 * Encode a 77-bit payload into 79 FT8 tones.
 * @param {Uint8Array} payload 10 bytes holding 77 bits
 * @returns {Uint8Array} 79 tone indices (0-7)
 */
export function payloadToTones(payload) {
  const a91 = addCrc(payload);
  const codeword = encode174(a91);

  const tones = new Uint8Array(FT8_NN);
  let mask = 0x80;
  let iByte = 0;
  const nextBit = () => {
    const bit = (codeword[iByte] & mask) !== 0 ? 1 : 0;
    mask >>= 1;
    if (mask === 0) {
      mask = 0x80;
      iByte++;
    }
    return bit;
  };
  for (let i = 0; i < FT8_NN; i++) {
    if (i < 7) tones[i] = FT8_COSTAS_PATTERN[i];
    else if (i >= 36 && i < 43) tones[i] = FT8_COSTAS_PATTERN[i - 36];
    else if (i >= 72) tones[i] = FT8_COSTAS_PATTERN[i - 72];
    else {
      const bits3 = (nextBit() << 2) | (nextBit() << 1) | nextBit();
      tones[i] = FT8_GRAY_MAP[bits3];
    }
  }
  return tones;
}

/**
 * Encode a message string into 79 FT8 tones.
 * @param {string} text Message (standard type-1 or free text)
 * @returns {Uint8Array|null} 79 tone indices, or null if unencodable
 */
export function messageToTones(text) {
  const payload = packMessage(text);
  if (!payload) return null;
  return payloadToTones(payload);
}
