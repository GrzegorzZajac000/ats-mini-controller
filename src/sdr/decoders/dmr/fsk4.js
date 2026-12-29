// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// 4800 symbols/s, SRRC α = 0.2. The 4FSK
// front end (own code, no dsp/filters.js): a polar discriminator
// on the complex input, the matched square-root raised cosine over 8 symbols
// at the input rate, and a free-running symbol clock. Blind symbol timing is
// the square-law line (Mengali & D'Andrea): the squared, offset-free
// filtered signal has a spectral line at the symbol rate whose phase is the
// sampling instant, read from a one-pole accumulator; a first-order loop
// moves the symbol instants toward it. The filtered stream is kept in a ring
// so a burst can be re-sampled at a refined position once its SYNC is found.
import { SYMBOL_RATE } from './codes.js';

export const DMR_RRC_SPAN = 6; // symbols (the specification starts at 8, tunable; 6 keeps the truncation ISI under -40 dB and the FIR 25 % shorter)
export const DMR_ROLLOFF = 0.2;
const TWO_PI = 2 * Math.PI;

/** The SRRC pulse at x symbol periods (textbook closed form), unit peak scale before normalisation. */
export function srrc(x, alpha = DMR_ROLLOFF) {
  if (Math.abs(x) < 1e-9) return 1 - alpha + (4 * alpha) / Math.PI;
  const sing = 1 / (4 * alpha);
  if (Math.abs(Math.abs(x) - sing) < 1e-9) {
    return (alpha / Math.SQRT2) * ((1 + 2 / Math.PI) * Math.sin(Math.PI / (4 * alpha)) + (1 - 2 / Math.PI) * Math.cos(Math.PI / (4 * alpha)));
  }
  const num = Math.sin(Math.PI * x * (1 - alpha)) + 4 * alpha * x * Math.cos(Math.PI * x * (1 + alpha));
  return num / (Math.PI * x * (1 - (4 * alpha * x) ** 2));
}

/** SRRC taps for `sps` samples a symbol over `span` symbols, unit energy. */
export function srrcTaps(sps, span = DMR_RRC_SPAN) {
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

const nextPow2 = n => 2 ** Math.ceil(Math.log2(n));

/**
 * @param {{ rateHz: number, onSymbol?: (k: number, pos: number, value: number) => void }} options
 *   onSymbol: the k-th symbol instant (fractional y index `pos`) and its filtered value in Hz.
 */
export function createFsk4Front({ rateHz, onSymbol = null }) {
  const fs = rateHz;
  const sps = fs / SYMBOL_RATE;
  const taps = srrcTaps(sps);
  const L = taps.length;
  const half = (L - 1) / 2;
  const delay = half;
  const R = nextPow2(Math.ceil(fs * 1.2));
  const mask = R - 1;
  const y = new Float32Array(R);
  const hist = new Float64Array(2 * L);
  let hAt = 0;
  let pI = 0;
  let pQ = 0;
  let n = 0; // number of y samples made
  const toHz = fs / TWO_PI;

  // timing line
  const rot = (2 * TWO_PI) / sps; // per accumulator step (every second sample)
  const stepRe = Math.cos(rot);
  const stepIm = Math.sin(rot);
  let cr = 1;
  let ci = 0;
  let aRe = 0;
  let aIm = 0;
  const lambda = 1 - 1 / (24 * sps);
  let level = 0;
  let acquiring = true;
  let peak = 0;
  let next = 2 * sps;
  let k = 0;
  const KP = 0.12;

  /** The filtered stream at a fractional index (Catmull-Rom through four samples). */
  function valueAt(pos) {
    const i = Math.floor(pos);
    const t = pos - i;
    const a = y[(i - 1) & mask];
    const b = y[i & mask];
    const c = y[(i + 1) & mask];
    const d = y[(i + 2) & mask];
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  }

  /** The same, linearly: for the SYNC search, which reads 24 symbols at a dozen offsets. */
  function valueLin(pos) {
    const i = Math.floor(pos);
    const a = y[i & mask];
    return a + (pos - i) * (y[(i + 1) & mask] - a);
  }

  function process(I, Q) {
    const len = I.length;
    for (let s = 0; s < len; s++) {
      const xi = I[s];
      const xq = Q[s];
      const f = Math.atan2(xq * pI - xi * pQ, xi * pI + xq * pQ) * toHz;
      pI = xi;
      pQ = xq;
      // FIR over a doubled delay line
      hist[hAt] = f;
      hist[hAt + L] = f;
      let acc = taps[half] * hist[hAt + L - half];
      for (let j = 0; j < half; j++) acc += taps[j] * (hist[hAt + L - j] + hist[hAt + L - (L - 1 - j)]);
      hAt = hAt + 1 === L ? 0 : hAt + 1;
      y[n & mask] = acc;
      level += (acc - level) * (1 / 4096);
      // The timing line is read at half the sample rate (the squared signal's band, 5.76 kHz, is under fs/4).
      // Nothing here runs once the slot clock is locked: the burst positions come from the SYNCs then.
      if (acquiring && (n & 1) === 0) {
        const dv = acc - level;
        const p = dv * dv;
        aRe = aRe * lambda + p * cr;
        aIm = aIm * lambda - p * ci;
        const nr = cr * stepRe - ci * stepIm;
        ci = cr * stepIm + ci * stepRe;
        cr = nr;
        if ((n & 2047) === 0) {
          const m = 1 / Math.hypot(cr, ci);
          cr *= m;
          ci *= m;
        }
      }
      n++;
      if (!acquiring) next = n + sps;
      while (next + 2 <= n - 1) {
        const value = valueLin(next);
        if (onSymbol) onSymbol(k, next, value);
        k++;
        if ((k & 3) === 0) peak = (-Math.atan2(aIm, aRe) / TWO_PI) * sps; // sample phase of the peak, mod sps (read every 4th symbol)
        let e = peak - (next % sps);
        e -= sps * Math.round(e / sps);
        next += sps + KP * e;
      }
    }
  }

  return {
    process,
    valueAt,
    valueLin,
    sps,
    delay,
    /** Count of y samples made; index n − 1 is the newest. */
    get index() { return n; },
    /** Oldest y index still in the ring (with room for interpolation). */
    get oldest() { return n - R + 3; },
    get symbols() { return k; },
    /** Symbol timing and the symbol stream run only while acquiring (not locked). */
    get acquiring() { return acquiring; },
    set acquiring(v) { acquiring = Boolean(v); },
    get lineStrength() { return Math.hypot(aRe, aIm); },
    reset() {
      y.fill(0);
      hist.fill(0);
      hAt = 0; pI = 0; pQ = 0; n = 0; cr = 1; ci = 0; aRe = 0; aIm = 0; level = 0; peak = 0; acquiring = true; next = 2 * sps; k = 0;
    },
  };
}
