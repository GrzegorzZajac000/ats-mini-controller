// App code (not a port).
// Small DSP pieces of the `vor` demodulator (textbook: Butterworth sections by
// the bilinear transform, Lyons "Understanding DSP"). Own file on purpose: it
// must not pull src/sdr/dsp/filters.js into a Worker graph.

/** Coefficients of a 2nd-order Butterworth-style low-pass (Q = 0.7071) or a section of a higher order (`q`). */
export function lowpassCoefficients(cutoffHz, rateHz, q = Math.SQRT1_2) {
  const w0 = (2 * Math.PI * cutoffHz) / rateHz;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  return {
    b0: (1 - cos) / 2 / a0,
    b1: (1 - cos) / a0,
    b2: (1 - cos) / 2 / a0,
    a1: (-2 * cos) / a0,
    a2: (1 - alpha) / a0,
  };
}

/** The two section Qs of a 4th-order Butterworth. */
export const BUTTER4_Q = Object.freeze([0.5411961, 1.3065630]);

/** A stateful biquad (transposed direct form II). `step(x)` filters one sample. */
export function createBiquad(c) {
  let z1 = 0;
  let z2 = 0;
  return {
    step(x) {
      const y = c.b0 * x + z1;
      z1 = c.b1 * x - c.a1 * y + z2;
      z2 = c.b2 * x - c.a2 * y;
      return y;
    },
    reset() {
      z1 = 0;
      z2 = 0;
    },
  };
}

/** Group delay (seconds) of one biquad at `hz`, by the phase slope of its response. */
export function groupDelaySeconds(c, hz, rateHz) {
  const phase = f => {
    const w = (2 * Math.PI * f) / rateHz;
    const cs = Math.cos(w);
    const sn = Math.sin(w);
    const c2 = Math.cos(2 * w);
    const s2 = Math.sin(2 * w);
    const nr = c.b0 + c.b1 * cs + c.b2 * c2;
    const ni = -(c.b1 * sn + c.b2 * s2);
    const dr = 1 + c.a1 * cs + c.a2 * c2;
    const di = -(c.a1 * sn + c.a2 * s2);
    return Math.atan2(ni, nr) - Math.atan2(di, dr);
  };
  const d = 0.5;
  let dphi = phase(hz + d) - phase(hz - d);
  dphi -= Math.round(dphi / (2 * Math.PI)) * 2 * Math.PI;
  return -dphi / (2 * Math.PI * 2 * d);
}
