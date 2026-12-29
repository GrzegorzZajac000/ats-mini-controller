// App code (not a port).
// Bitwise CRC by polynomial long division (Peterson & Brown 1961; Lin &
// Costello ch. 4: the remainder of x^w·M(x) mod g(x)), and the simple
// modular byte-sum checksum. Protocol-free.
//
// Conventions:
// - `poly` is the generator WITHOUT its x^width term, MSB first (not
//   reflected); `init` is the register before the first bit; the result is
//   `register ⊕ xorOut`. Bits are fed first-sent first, as 0/1 values.
// - The returned function is (bits, from = 0, to = bits.length) → integer
//   (unsigned, width <= 32). The register after a prefix is
//   crcBits({ …, xorOut: 0 })(bits, 0, n).

/**
 * @param {{ width: number, poly: number, init: number, xorOut: number }} options
 * @returns {(bits: ArrayLike<number>, from?: number, to?: number) => number}
 */
export function crcBits({ width, poly, init, xorOut } = {}) {
  if (!Number.isInteger(width) || width < 1 || width > 32) throw new Error('crc: width must be 1..32');
  const mask = width === 32 ? 0xffffffff : (2 ** width) - 1;
  for (const [name, v] of [['poly', poly], ['init', init], ['xorOut', xorOut]]) {
    if (!Number.isInteger(v) || v < 0 || v > mask) throw new Error(`crc: ${name} must fit ${width} bits`);
  }
  const top = 2 ** (width - 1);
  return (bits, from = 0, to = bits.length) => {
    let reg = init;
    for (let i = from; i < to; i++) {
      const feedback = ((reg >= top ? 1 : 0) ^ (bits[i] & 1)) === 1;
      reg = ((reg * 2) % (mask + 1));
      if (feedback) reg = (reg ^ poly) >>> 0;
    }
    return (reg ^ xorOut) >>> 0;
  };
}

/** The sum of `bytes` (unsigned) modulo `modulus`. */
export function checksumMod(bytes, modulus) {
  if (!Number.isInteger(modulus) || modulus < 1) throw new Error('checksumMod: modulus must be a positive integer');
  let sum = 0;
  for (let i = 0; i < bytes.length; i++) sum += bytes[i];
  return sum % modulus;
}
