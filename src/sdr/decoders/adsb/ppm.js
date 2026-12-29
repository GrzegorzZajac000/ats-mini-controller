// Clean-room implementation of ADS-B / Mode S decoding, written
// from a specification built on ICAO Annex 10 Vol. IV and Doc 9871
// and textbooks. No GPL/LGPL decoder source was consulted.
// Spec: the ADS-B clean-room specification
// (its receiver rules). Pulse-position detection on the capture's
// magnitude: interval energy as the sample-and-hold integral (here
// through a prefix sum, so any interval costs two lookups), a noise floor
// per 2 048-sample window, the four-pulse preamble test,
// the sub-sample phase search, and the 1 µs-cell slicer with a
// confidence per bit. The decoder owns what a frame means.
import { frameBitsFor } from './frames.js';

/** Preamble rule 2 (tunable): the mean pulse level over the floor. */
export const PREAMBLE_MIN_SNR_DB = 6;
/**
 * Preamble rule 1 (tuned): the mean pulse level over
 * the mean quiet level, as a ratio of levels. The spec's starting value
 * 2.0 (6 dB) turned away a third of the true preambles at 10 dB pulse SNR
 * at 2.4 MS/s; 1.4 (3 dB) takes 95 % at 14 dB instead of 15. The parity
 * still decides what a frame is.
 */
export const PREAMBLE_QUIET_RATIO = 1.4;
/** The noise-floor window. */
export const NOISE_WINDOW = 2048;
/** The sub-sample phases tried, in samples. */
export const PHASES = Object.freeze([-0.4, -0.2, 0, 0.2, 0.4]);
/** ε in the bit confidence. */
const EPS = 1e-9;

// The boundaries of the pulse and quiet intervals, in µs from t0.
const BOUNDS_US = [0, 0.5, 1.0, 1.5, 3.5, 4.0, 4.5, 5.0, 7.5];
const SNR_MIN = 10 ** (PREAMBLE_MIN_SNR_DB / 20);

/** Samples a 112-bit reply needs after its start, plus the phase and the neighbour. */
export const needSamples = fs => Math.ceil(((8 + 112) * fs) / 1e6) + 3;

/** The median of a Float32Array window (in place; quickselect). */
function medianInPlace(a, n) {
  const k = n >> 1;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const pivot = a[(lo + hi) >> 1];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (a[i] < pivot) i++;
      while (a[j] > pivot) j--;
      if (i <= j) {
        const t = a[i];
        a[i] = a[j];
        a[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) hi = j;
    else if (k >= i) lo = i;
    else break;
  }
  return a[k];
}

/**
 * The detector for one sample rate. `scan` walks the start samples
 * from … to − 1 of a magnitude buffer and calls `onFrame(frame, nBits,
 * minConfidence, startSample)` for each sliced frame of a kept DF; it
 * answers true when the frame was taken (the search goes on after its
 * end) or false (the search goes on at the next sample).
 */
export function createPpm(fs) {
  const spu = fs / 1e6;
  const need = needSamples(fs);
  // The interval energy at an integer start: each preamble pulse as (sample offset, weight)
  // pairs (worked out for this rate), for the hot loop.
  const PULSES_US = [[0, 0.5], [1.0, 1.5], [3.5, 4.0], [4.5, 5.0]];
  const pulseOff = [];
  const pulseW = [];
  for (const [a, b] of PULSES_US) {
    const x0 = a * spu;
    const x1 = b * spu;
    const offs = [];
    const ws = [];
    for (let j = Math.floor(x0); j < Math.ceil(x1); j++) {
      offs.push(j);
      ws.push(Math.min(x1, j + 1) - Math.max(x0, j));
    }
    while (offs.length < 3) {
      offs.push(0);
      ws.push(0);
    }
    pulseOff.push(...offs);
    pulseW.push(...ws);
  }
  const [a0, a1, a2, b0, b1, b2, c0, c1, c2, d0, d1, d2] = pulseOff;
  const [wa0, wa1, wa2, wb0, wb1, wb2, wc0, wc1, wc2, wd0, wd1, wd2] = pulseW;
  // A local prefix sum (the sample-and-hold integral) over a window round
  // the candidates, built only where rule 2 passes.
  const LOCAL = 4096;
  const lS = new Float64Array(LOCAL + 1);
  let lBase = 0;
  let lEnd = -1;
  let m = null;
  const frame = new Uint8Array(14);
  const window = new Float32Array(NOISE_WINDOW >> 2);
  const stats = { droppedDf: 0 };

  function ensureLocal(k, len) {
    if (k - 2 >= lBase && k + need <= lEnd) return;
    lBase = Math.max(0, k - 2);
    const n = Math.min(LOCAL, len - lBase);
    let acc = 0;
    lS[0] = 0;
    for (let i = 0; i < n; i++) {
      acc += m[lBase + i];
      lS[i + 1] = acc;
    }
    lEnd = lBase + n;
  }

  /** C(x): the integral of the held magnitude from lBase to x (in samples). */
  const C = x => {
    const i = Math.floor(x);
    return lS[i - lBase] + (x - i) * m[i];
  };

  const cx = new Float64Array(BOUNDS_US.length);
  /** P − (2/5)Q at a start x (preamble rule 4's score), and P, Q in pq. */
  const pq = new Float64Array(2);
  function scoreAtX(x) {
    const c = cx;
    for (let b = 0; b < 9; b++) c[b] = C(x + BOUNDS_US[b] * spu);
    const P = c[1] - c[0] + c[3] - c[2] + c[5] - c[4] + c[7] - c[6];
    const Q = c[2] - c[1] + c[4] - c[3] + c[6] - c[5] + c[8] - c[7];
    pq[0] = P;
    pq[1] = Q;
    return P - 0.4 * Q;
  }

  let minConf = 1;
  /** Slice bits first … n into frame, keeping the lowest confidence. */
  function slice(x0, first, n) {
    const h = 0.5 * spu;
    let start = C(x0 + (8 + first - 1) * spu);
    for (let bit = first; bit <= n; bit++) {
      const t = x0 + (8 + bit - 1) * spu;
      const mid = C(t + h);
      const end = C(t + spu);
      const A = mid - start;
      const B = end - mid;
      const byte = (bit - 1) >> 3;
      const mask = 0x80 >>> ((bit - 1) & 7);
      if (A > B) frame[byte] |= mask;
      else frame[byte] &= ~mask;
      const conf = Math.abs(A - B) / (A + B + EPS);
      if (conf < minConf) minConf = conf;
      start = end;
    }
  }

  return {
    stats,
    /**
     * The median of every 4th magnitude of a
     * NOISE_WINDOW window (an estimate of the window's median at a quarter
     * of the cost; the input is not touched).
     */
    noiseFloor(mag, at) {
      const n = NOISE_WINDOW >> 2;
      for (let i = 0; i < n; i++) window[i] = mag[at + 4 * i];
      return medianInPlace(window, n);
    },
    /**
     * @param {Float32Array} mag magnitudes, len of them valid
     * @param {(k: number) => number} nfAt the noise floor that applies at sample k
     * @param {(k: number) => number} nfSpan how many samples after k it still applies to
     * @returns {number} the sample the next search starts at
     */
    scan(mag, len, from, to, nfAt, nfSpan, onFrame) {
      m = mag;
      lEnd = -1;
      // Rule 2 in level terms: the mean pulse level P / (2 µs · fs)
      // over the floor, so P itself against 2·spu·nf·SNR_MIN; the floor is
      // looked up once per noise window.
      const pScale = 2 * spu * SNR_MIN;
      let k = Math.max(from, 1);
      let thr = 0;
      let thrUntil = -1;
      while (k < to) {
        if (k > thrUntil) {
          thr = nfAt(k) * pScale;
          thrUntil = k + nfSpan(k);
        }
        const p1 = wa0 * mag[k + a0] + wa1 * mag[k + a1] + wa2 * mag[k + a2];
        const p2 = wb0 * mag[k + b0] + wb1 * mag[k + b1] + wb2 * mag[k + b2];
        const p3 = wc0 * mag[k + c0] + wc1 * mag[k + c1] + wc2 * mag[k + c2];
        const p4 = wd0 * mag[k + d0] + wd1 * mag[k + d1] + wd2 * mag[k + d2];
        const P = p1 + p2 + p3 + p4;
        if (P < thr) {
          k++;
          continue;
        }
        // Rule 3: no pulse 6 dB under the mean.
        const floor = P / 8;
        if (p1 < floor || p2 < floor || p3 < floor || p4 < floor) {
          k++;
          continue;
        }
        ensureLocal(k, len);
        const score = scoreAtX(k);
        // Rule 1: the pulses over the quiet.
        if (pq[0] * 0.5 < PREAMBLE_QUIET_RATIO * (pq[1] / 5)) {
          k++;
          continue;
        }
        // Rule 4: a local maximum of P − (2/5)Q (ties go to the later start).
        if (scoreAtX(k - 1) > score || scoreAtX(k + 1) >= score) {
          k++;
          continue;
        }
        // The best phase.
        let x0 = k;
        let best = score;
        for (const phi of PHASES) {
          if (phi === 0 || k + phi < lBase) continue;
          const sc = scoreAtX(k + phi);
          if (sc > best) {
            best = sc;
            x0 = k + phi;
          }
        }
        // The DF first.
        minConf = 1;
        slice(x0, 1, 5);
        const nBits = frameBitsFor(frame[0] >>> 3);
        if (nBits === 0) {
          stats.droppedDf += 1;
          k++;
          continue;
        }
        slice(x0, 6, nBits);
        if (onFrame(frame, nBits, minConf, x0)) {
          // On after the frame's end.
          k = Math.max(k + 1, Math.ceil(x0 + (8 + nBits) * spu));
        } else {
          k++;
        }
      }
      return k;
    },
  };
}
