// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the ADS-B clean-room specification.
// The Mode S parity (Annex 10 Vol. IV 3.1.2.3.3): CRC-24 with generator
// 0x1FFF409, table-driven over bytes, the syndrome of a received
// frame and the one-bit error table.

/** G(x)'s 24 bits below the leading term. */
export const CRC24_POLY = 0xfff409;

/** TABLE[i]: the bit-serial register after feeding the 8 bits of i into a zero register. */
const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let reg = 0;
    for (let b = 7; b >= 0; b--) {
      const fb = ((reg >>> 23) & 1) ^ ((i >>> b) & 1);
      reg = (reg << 1) & 0xffffff;
      if (fb) reg ^= CRC24_POLY;
    }
    t[i] = reg;
  }
  return t;
})();

/** The 24-bit parity of the first `bytes` bytes of `frame` (a Uint8Array, bits in transmission order). */
export function crc24(frame, bytes) {
  let reg = 0;
  for (let i = 0; i < bytes; i++) reg = ((reg << 8) ^ TABLE[((reg >>> 16) ^ frame[i]) & 0xff]) & 0xffffff;
  return reg;
}

/** The bit-serial form (the reference the table is tested against). */
export function crc24Bits(bits) {
  let reg = 0;
  for (const b of bits) {
    const fb = ((reg >>> 23) & 1) ^ (b & 1);
    reg = (reg << 1) & 0xffffff;
    if (fb) reg ^= CRC24_POLY;
  }
  return reg;
}

/** The last 24 bits of an N-bit frame (N = 56 or 112) as a number. */
export function parityField(frame, nBits) {
  const at = nBits / 8 - 3;
  return (frame[at] << 16) | (frame[at + 1] << 8) | frame[at + 2];
}

/** S = parity(first k bits) ⊕ the received last 24 bits. */
export function syndrome(frame, nBits) {
  return (crc24(frame, nBits / 8 - 3) ^ parityField(frame, nBits)) >>> 0;
}

/**
 * S112[k] (k = 1 … 112), the syndrome of the 112-bit frame with only
 * bit k set; a short frame's S56[k] = S112[k + 56]. A map from syndrome to
 * k for each length.
 */
function oneBitTable(nBits) {
  const map = new Map();
  const frame = new Uint8Array(nBits / 8);
  for (let k = 1; k <= nBits; k++) {
    frame.fill(0);
    frame[(k - 1) >> 3] = 0x80 >>> ((k - 1) & 7);
    map.set(syndrome(frame, nBits), k);
  }
  return map;
}

let tables = null;

/** k (1-based) of the single bit whose error gives this syndrome, or 0 when none does. */
export function oneBitError(s, nBits) {
  if (!tables) tables = { 56: oneBitTable(56), 112: oneBitTable(112) };
  return tables[nBits]?.get(s) ?? 0;
}

/** Flip bit k (1-based) of the frame in place. */
export function flipBit(frame, k) {
  frame[(k - 1) >> 3] ^= 0x80 >>> ((k - 1) & 7);
}
