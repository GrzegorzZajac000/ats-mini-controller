// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// The π/4-DQPSK front end (own code, no dsp/filters.js):
// the textbook SRRC matched filter (roll-off 0.35, span 8 symbols), the
// differential detector (no absolute carrier phase is ever needed), the
// dibit slicer against the four ideals, and the per-burst carrier-offset
// estimate with the five acquisition bins. S(0) = 1 restarts at every burst's
// SN0; only phase differences between consecutive symbols are read.
export const SYMBOL_RATE = 18_000;
export const SLOT_SYMBOLS = 255;
export const SLOT_MS = (SLOT_SYMBOLS / SYMBOL_RATE) * 1000;
/** Roll-off of the matched SRRC. */
export const TETRA_ROLLOFF = 0.35;
/** Filter span in symbols (tunable). */
export const TETRA_RRC_SPAN = 8;
/** Acquisition offset hypotheses in Hz (tunable). */
export const ACQ_BINS = Object.freeze([-2000, -1000, 0, 1000, 2000]);
/** Per-symbol acceptance half-width around an ideal (tunable). */
export const SYMBOL_TOL = Math.PI / 8;
/** Offset tracking weight per burst (tunable). */
export const OFFSET_WEIGHT = 0.25;

const TWO_PI = 2 * Math.PI;

/**
 * Dibit (first bit, second bit) → differential phase (table 5.1):
 * 11 → −3π/4, 01 → +3π/4, 00 → +π/4, 10 → −π/4.
 */
export function dibitPhase(b1, b0) {
  if (b1 === 1) return b0 === 1 ? -0.75 * Math.PI : -0.25 * Math.PI;
  return b0 === 1 ? 0.75 * Math.PI : 0.25 * Math.PI;
}

/** Differential phase → the nearest dibit [b1, b0] with its signed error. */
export function sliceDibit(angle) {
  const a = wrapPi(angle);
  let best = null;
  let bestErr = Infinity;
  for (const [b1, b0] of [[0, 0], [0, 1], [1, 1], [1, 0]]) {
    const err = wrapPi(a - dibitPhase(b1, b0));
    if (Math.abs(err) < Math.abs(bestErr)) {
      bestErr = err;
      best = [b1, b0];
    }
  }
  return { b1: best[0], b0: best[1], err: bestErr };
}

/** Wrap to (−π, π]. */
export function wrapPi(a) {
  let v = a % TWO_PI;
  if (v <= -Math.PI) v += TWO_PI;
  else if (v > Math.PI) v -= TWO_PI;
  return v;
}

/** The SRRC pulse at x symbol periods (textbook closed form). */
export function srrc(x, alpha = TETRA_ROLLOFF) {
  if (Math.abs(x) < 1e-9) return 1 - alpha + (4 * alpha) / Math.PI;
  const sing = 1 / (4 * alpha);
  if (Math.abs(Math.abs(x) - sing) < 1e-9) {
    return (alpha / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
  }
  const num = Math.sin(Math.PI * x * (1 - alpha)) + 4 * alpha * x * Math.cos(Math.PI * x * (1 + alpha));
  return num / (Math.PI * x * (1 - (4 * alpha * x) ** 2));
}

/** SRRC taps for `sps` samples a symbol over `span` symbols, unit energy. */
export function srrcTaps(sps, span = TETRA_RRC_SPAN) {
  const half = Math.floor((span * sps) / 2);
  const taps = new Float64Array(2 * half + 1);
  let e = 0;
  for (let i = 0; i < taps.length; i++) {
    taps[i] = srrc((i - half) / sps);
    e += taps[i] * taps[i];
  }
  const norm = 1 / Math.sqrt(e);
  for (let i = 0; i < taps.length; i++) taps[i] *= norm;
  return taps;
}

/**
 * Streaming complex FIR (the matched filter). `process(I, Q)` returns the
 * filtered blocks, same length; the group delay is `(taps.length - 1) / 2`
 * samples. The history is a fixed ring of the last L samples, stored twice
 * (index p and p + L) so the tap loop reads one contiguous run with no
 * per-block allocation and no bounds fallbacks; before the
 * first L samples the ring holds zeros, as an empty history did.
 * `reset()` clears the history.
 */
export function createIqFilter(taps) {
  const L = taps.length;
  const half = (L - 1) / 2;
  const ringI = new Float64Array(2 * L);
  const ringQ = new Float64Array(2 * L);
  const mid = L >> 1;
  let symmetric = true;
  for (let j = 0; j < mid; j++) if (taps[j] !== taps[L - 1 - j]) symmetric = false;
  let p = 0;
  return {
    delay: half,
    process(I, Q) {
      const n = I.length;
      const outI = new Float32Array(n);
      const outQ = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const x = I[i];
        const y = Q[i];
        ringI[p] = x;
        ringI[p + L] = x;
        ringQ[p] = y;
        ringQ[p + L] = y;
        // Newest sample at p + L, x[n − j] at p + L − j for j < L.
        const top = p + L;
        let a = 0;
        let b = 0;
        if (symmetric) {
          // h[j] = h[L−1−j]: pair the taps, half the multiplies.
          const far = top - L + 1;
          for (let j = 0; j < mid; j++) {
            a += taps[j] * (ringI[top - j] + ringI[far + j]);
            b += taps[j] * (ringQ[top - j] + ringQ[far + j]);
          }
          if (L & 1) {
            a += taps[mid] * ringI[top - mid];
            b += taps[mid] * ringQ[top - mid];
          }
        } else {
          for (let j = 0; j < L; j++) {
            a += taps[j] * ringI[top - j];
            b += taps[j] * ringQ[top - j];
          }
        }
        outI[i] = a;
        outQ[i] = b;
        p = p + 1 === L ? 0 : p + 1;
      }
      return { I: outI, Q: outQ };
    },
    reset() {
      ringI.fill(0);
      ringQ.fill(0);
      p = 0;
    },
  };
}

/**
 * Mean wrapped residual of measured differential angles `d` against the
 * ideal transitions: the carrier-offset estimate over a training field.
 * `from` is the index of the first ideal in `d`.
 */
export function estimateOffset(d, from, ideals) {
  let s = 0;
  let c = 0;
  for (let i = 0; i < ideals.length; i++) {
    const r = wrapPi(d[from + i] - ideals[i]);
    s += Math.sin(r);
    c += Math.cos(r);
  }
  return Math.atan2(s / ideals.length, c / ideals.length);
}

/** Errors of `d` against `ideals` past the tolerance `tol`, derotated by `rot` per symbol. */
export function patternErrors(d, from, ideals, rot = 0, tol = SYMBOL_TOL) {
  // A carrier offset adds a CONSTANT rotation to every differential symbol
  // (d[k] carries 2πf/18000 beyond the data step), so the hypothesis is a
  // constant, not a ramp.
  let errors = 0;
  for (let i = 0; i < ideals.length; i++) {
    if (Math.abs(wrapPi(d[from + i] - rot - ideals[i])) > tol) errors++;
  }
  return errors;
}
