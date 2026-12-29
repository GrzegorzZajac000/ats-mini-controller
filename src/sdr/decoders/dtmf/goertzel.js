// App code (not a port).
// The Goertzel recursion (R. Lyons, "Understanding Digital Signal
// Processing", 3rd ed., §13.17) for the DTMF bank (ITU-T Q.23 frequencies).

/**
 * |X(ω)|² of x[0 … n) at one frequency, `coeff` = 2 cos ω: the power of the
 * DFT term Σ x[i] e^(−jωi), without its phase.
 */
export function goertzelPower(x, n, coeff) {
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = x[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/**
 * The complex outputs y_k = s[n−1] − e^(−jω_k) s[n−2] = e^(jω_k(n−1))·X(ω_k)
 * of eight frequencies in one pass over the window (the recursions side by
 * side): re in out[2k], im in out[2k + 1]. The phase differs from the DFT's
 * by the constant ω_k(n−1), which cancels between two windows of the same
 * length (the frequency check in detector.js).
 */
export function goertzelBank(x, n, coeff, cosW, sinW, out) {
  const c0 = coeff[0]; const c1 = coeff[1]; const c2 = coeff[2]; const c3 = coeff[3];
  const c4 = coeff[4]; const c5 = coeff[5]; const c6 = coeff[6]; const c7 = coeff[7];
  let a0 = 0, b0 = 0, a1 = 0, b1 = 0, a2 = 0, b2 = 0, a3 = 0, b3 = 0;
  let a4 = 0, b4 = 0, a5 = 0, b5 = 0, a6 = 0, b6 = 0, a7 = 0, b7 = 0;
  for (let i = 0; i < n; i++) {
    const v = x[i];
    let t;
    t = v + c0 * a0 - b0; b0 = a0; a0 = t;
    t = v + c1 * a1 - b1; b1 = a1; a1 = t;
    t = v + c2 * a2 - b2; b2 = a2; a2 = t;
    t = v + c3 * a3 - b3; b3 = a3; a3 = t;
    t = v + c4 * a4 - b4; b4 = a4; a4 = t;
    t = v + c5 * a5 - b5; b5 = a5; a5 = t;
    t = v + c6 * a6 - b6; b6 = a6; a6 = t;
    t = v + c7 * a7 - b7; b7 = a7; a7 = t;
  }
  const s1 = [a0, a1, a2, a3, a4, a5, a6, a7];
  const s2 = [b0, b1, b2, b3, b4, b5, b6, b7];
  for (let k = 0; k < 8; k++) {
    out[2 * k] = s1[k] - cosW[k] * s2[k];
    out[2 * k + 1] = sinW[k] * s2[k];
  }
}
