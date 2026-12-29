// Clean-room implementation of POCSAG decoding, written
// from a specification built on ITU-R M.584-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// BCH(31,21) plus even parity: the encoder, the
// syndrome table of every 1- and 2-bit error pattern inside the 31-bit
// block (496 distinct syndromes), and the decision rule (at most
// two errors in the extended code, three detected, never shown as clean).

/** g(x) = x¹⁰ + x⁹ + x⁸ + x⁶ + x⁵ + x³ + 1, the x¹⁰ coefficient as MSB. */
export const BCH_GENERATOR = 0x769;

function popcount(v) {
  v -= (v >>> 1) & 0x55555555;
  v = (v & 0x33333333) + ((v >>> 2) & 0x33333333);
  return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
}

/** The remainder of a 31-bit polynomial (bit 30 = x³⁰) divided by g(x): 10 bits. */
export function bchSyndrome(c31) {
  let r = c31 >>> 0;
  for (let b = 30; b >= 10; b--) if ((r >>> b) & 1) r ^= BCH_GENERATOR << (b - 10);
  return r & 0x3ff;
}

/** The 32-bit codeword of a 21-bit information part. */
export function bchEncode(info21) {
  const shifted = (info21 & 0x1fffff) << 10;
  const c31 = (shifted | bchSyndrome(shifted)) >>> 0;
  return ((c31 << 1) | (popcount(c31) & 1)) >>> 0;
}

// syndrome → the 31-bit error mask (0 = not a 1- or 2-bit pattern) and its weight.
const MASKS = new Int32Array(1024);
const WEIGHTS = new Uint8Array(1024);
for (let i = 0; i < 31; i++) {
  const a = 1 << i;
  const s = bchSyndrome(a);
  MASKS[s] = a;
  WEIGHTS[s] = 1;
  for (let j = i + 1; j < 31; j++) {
    const m = a | (1 << j);
    const t = bchSyndrome(m);
    MASKS[t] = m;
    WEIGHTS[t] = 2;
  }
}

/**
 * A received 32-bit word → (info21 | corrected << 21), or -1 when it
 * is rejected (no 1- or 2-bit pattern explains it, or the parity says a
 * third error). `corrected` counts the parity bit when it was the one wrong.
 */
export function bchDecode(word) {
  const w = word >>> 0;
  let c31 = w >>> 1;
  const p = w & 1;
  let n = 0;
  const s = bchSyndrome(c31);
  if (s !== 0) {
    const weight = WEIGHTS[s];
    if (weight === 0) return -1;
    c31 = (c31 ^ MASKS[s]) >>> 0;
    n = weight;
  }
  if ((popcount(c31) + p) & 1) n += 1;
  if (n > 2) return -1;
  return (c31 >>> 10) | (n << 21);
}

export { popcount };
