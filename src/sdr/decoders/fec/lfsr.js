// App code (not a port).
// A linear-feedback shift register run as the linear recurrence of its
// characteristic polynomial (Golomb, "Shift Register Sequences"; Lin &
// Costello ch. 2). Protocol-free.
//
// Convention: for the polynomial
// x^width + Σ x^t (t in `taps`, the constant term 1 included as tap 0 for a
// primitive one) the output bits satisfy
//   s[i + width] = XOR of s[i + t] for t in taps,
// and bit j of `init` is s[j]. So the CCSDS pseudo-random sequence,
// h(x) = x^8 + x^7 + x^5 + x^3 + 1 with every stage 1, is
// { width: 8, taps: [7, 5, 3, 0], init: 0xff }.

/**
 * @param {{ width: number, taps: number[], init: number }} register
 * @param {number} length number of bits
 * @returns {Uint8Array}
 */
export function lfsrSequence({ width, taps, init } = {}, length) {
  if (!Number.isInteger(width) || width < 1 || width > 30) throw new Error('lfsr: width must be 1..30');
  if (!Array.isArray(taps) || taps.length === 0 || taps.some(t => !Number.isInteger(t) || t < 0 || t >= width)) throw new Error('lfsr: every tap must be 0..width−1');
  if (!Number.isInteger(init) || init < 0 || init >= 2 ** width) throw new Error('lfsr: init must fit the register');
  if (!Number.isInteger(length) || length < 0) throw new Error('lfsr: length must be a non-negative integer');
  let tapMask = 0;
  for (const t of taps) tapMask |= 1 << t;
  const out = new Uint8Array(length);
  let reg = init;
  for (let i = 0; i < length; i++) {
    out[i] = reg & 1;
    let fb = reg & tapMask;
    fb ^= fb >>> 16;
    fb ^= fb >>> 8;
    fb ^= fb >>> 4;
    fb ^= fb >>> 2;
    fb ^= fb >>> 1;
    reg = (reg >>> 1) | ((fb & 1) << (width - 1));
  }
  return out;
}
