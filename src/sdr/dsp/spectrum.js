// The spectrum analyzer: windowed complex FFT → dBFS → EMA averaging →
// peak/min holds → auto-range floor/ceiling. Fed corrected capture IQ by
// the service; analyzed on the Display frame clock (the service throttles,
// low-CPU halves the size). The math mirrors demod/spectrum-analyzer.js
// (window → FFT → magnitude → dB → EMA); the holds and
// the smoothed auto-range are this app's own. Buffers returned are LIVE:
// the caller copies before emitting.
//
// The scanner (src/sdr/scan/) runs a second, small instance of its own and
// reads it through powerFrame(): linear bin powers, no averaging, no holds,
// so a frame is the capture of that moment and nothing else. Those
// additions are app code (not a port), like the holds.

import { FFT } from './fft.js';
import {
  blackman,
  blackmanHarris,
  flattop,
  hamming,
  hann,
  rectangular,
} from './window-functions.js';

const WINDOW_FNS = {
  rectangular,
  hann,
  hamming,
  blackman,
  'blackman-harris': blackmanHarris,
  flattop,
};

// Peak/min traces relax toward the live trace this fast (dB per second),
// so a held peak melts instead of freezing forever.
const HOLD_RELAX_DB_PER_SEC = 6;
// The auto-range floor/ceiling: fast toward new extremes (a fresh loud
// signal fits within a few frames), slow back (the scale must not breathe).
const AUTO_FAST_DB_PER_SEC = 600;
const AUTO_SLOW_DB_PER_SEC = 6;

export class SpectrumAnalyzer {
  constructor({ fftSize = 8192, window = 'blackman-harris', averaging = 0.3 } = {}) {
    this.fftSize = 0;
    this.window = null;
    this.averaging = averaging;
    this.fifoI = new Float32Array(0);
    this.fifoQ = new Float32Array(0);
    this.fifoLen = 0;
    this.fft = null;
    this.real = new Float32Array(0);
    this.imag = new Float32Array(0);
    this.avg = null;
    this.peak = null;
    this.min = null;
    this.floorDb = null;
    this.ceilDb = null;
    this.lastAt = 0;
    this.configure({ fftSize, window, averaging });
  }

  configure({ fftSize, window, averaging }) {
    if (Number.isFinite(averaging)) this.averaging = Math.min(1, Math.max(0.01, averaging));
    if (fftSize !== this.fftSize || window !== this.window) {
      this.fftSize = fftSize;
      this.window = window;
      this.fft = FFT.ofLength(fftSize);
      this.fft.setWindow(WINDOW_FNS[window] ?? blackmanHarris);
      this.fifoI = new Float32Array(fftSize);
      this.fifoQ = new Float32Array(fftSize);
      this.fifoLen = 0;
      this.real = new Float32Array(this.fft.length);
      this.imag = new Float32Array(this.fft.length);
      this.enbwBins = noiseBandwidthBins(this.fft.window, this.fft.length);
      // A new size/window invalidates every trace (bins move, gains move).
      this.avg = null;
      this.peak = null;
      this.min = null;
      this.floorDb = null;
      this.ceilDb = null;
    }
  }

  /**
   * The window's equivalent noise bandwidth in bins, N·Σw² / (Σw)²: how
   * many bins' worth of white noise one bin of powerFrame() collects
   * (Blackman-Harris 2.0, Hann 1.5, rectangular 1). A sum of bin powers
   * divided by it is the power inside those bins.
   */
  get enbw() {
    return this.enbwBins;
  }

  /**
   * Forget everything the stream taught: the averaged trace, the holds,
   * the auto-range and the samples waiting in the FIFO. A capture that
   * moved (a scanner hop) must not smear the old one into the new.
   */
  reset() {
    this.fifoLen = 0;
    this.avg = null;
    this.peak = null;
    this.min = null;
    this.floorDb = null;
    this.ceilDb = null;
    this.avgSeeded = false;
    this.lastAt = 0;
  }

  /**
   * Append capture IQ; only the latest fftSize samples are kept. `start`
   * and `end` take part of a block without cutting a view of it (the
   * scanner splits blocks at its frame edges and allocates nothing per
   * block); the display passes whole blocks.
   */
  feed(I, Q, start = 0, end = I.length) {
    if (start !== 0 || end !== I.length) {
      this.feedRange(I, Q, start, end);
      return;
    }
    const n = this.fftSize;
    const room = n - this.fifoLen;
    if (I.length >= n) {
      this.fifoI.set(I.subarray(I.length - n));
      this.fifoQ.set(Q.subarray(Q.length - n));
      this.fifoLen = n;
      return;
    }
    if (I.length > room) {
      const drop = I.length - room;
      this.fifoI.copyWithin(0, drop, this.fifoLen);
      this.fifoQ.copyWithin(0, drop, this.fifoLen);
      this.fifoLen -= drop;
    }
    this.fifoI.set(I, this.fifoLen);
    this.fifoQ.set(Q, this.fifoLen);
    this.fifoLen += I.length;
  }

  feedRange(I, Q, start, end) {
    const n = this.fftSize;
    const count = Math.max(0, end - start);
    if (count >= n) {
      const from = end - n;
      for (let i = 0; i < n; i++) {
        this.fifoI[i] = I[from + i];
        this.fifoQ[i] = Q[from + i];
      }
      this.fifoLen = n;
      return;
    }
    const room = n - this.fifoLen;
    if (count > room) {
      const drop = count - room;
      this.fifoI.copyWithin(0, drop, this.fifoLen);
      this.fifoQ.copyWithin(0, drop, this.fifoLen);
      this.fifoLen -= drop;
    }
    const at = this.fifoLen;
    for (let i = 0; i < count; i++) {
      this.fifoI[at + i] = I[start + i];
      this.fifoQ[at + i] = Q[start + i];
    }
    this.fifoLen += count;
  }

  get ready() {
    return this.fifoLen >= this.fftSize;
  }

  /**
   * The latest window as linear bin powers, |X|² / coherentGain², fftshifted
   * like analyze() (DC in the middle), into `out` (length fftSize). A
   * bin-centred tone of amplitude a reads a²; white noise of total power σ²
   * reads σ²·enbw / N a bin. Touches no average, hold or auto-range, so the
   * display's frames are the same whether or not this runs. False until a
   * full window was fed.
   */
  powerFrame(out) {
    if (!this.ready) return false;
    const n = this.fft.length;
    this.fft.transform(this.fifoI, this.fifoQ, this.real, this.imag);
    const inv = 1 / (this.fft.coherentGain * this.fft.coherentGain);
    const half = n >> 1;
    const real = this.real;
    const imag = this.imag;
    // Two runs instead of a modulo per bin: the upper half of the FFT
    // (negative frequencies) goes first.
    for (let b = 0; b < half; b++) {
      const src = b + half;
      out[b] = (real[src] * real[src] + imag[src] * imag[src]) * inv;
    }
    for (let b = half; b < n; b++) {
      const src = b - half;
      out[b] = (real[src] * real[src] + imag[src] * imag[src]) * inv;
    }
    return true;
  }

  /**
   * One dB frame from the latest window (null until a full window fed).
   * nowMs drives the hold/auto-range relaxations (pass a fake clock in
   * tests; the service passes performance.now()).
   */
  analyze(nowMs) {
    if (!this.ready) return null;
    const n = this.fft.length;
    this.fft.transform(this.fifoI, this.fifoQ, this.real, this.imag);
    const gain = this.fft.coherentGain;
    if (!this.avg || this.avg.length !== n) {
      this.avg = new Float32Array(n);
      this.peak = new Float32Array(n).fill(-160);
      this.min = new Float32Array(n).fill(20);
      this.avgSeeded = false;
    }
    // No upper clamp: a background tab returning after a minute SHOULD melt
    // its holds in one frame — that time genuinely passed.
    const dt = this.lastAt > 0 ? Math.max(0, (nowMs - this.lastAt) / 1000) : 0;
    this.lastAt = nowMs;
    const alpha = this.averaging;
    const relax = HOLD_RELAX_DB_PER_SEC * dt;
    const half = n >> 1;
    let floor = Infinity;
    let ceil = -Infinity;
    for (let b = 0; b < n; b++) {
      // fftshift: bin 0 (DC) lands in the middle for the canvas.
      const src = (b + half) % n;
      const mag = Math.hypot(this.real[src], this.imag[src]) / gain;
      const db = 20 * Math.log10(Math.max(mag, 1e-8));
      const smoothed = !this.avgSeeded ? db : alpha * db + (1 - alpha) * this.avg[b];
      this.avg[b] = smoothed;
      this.peak[b] = Math.max(smoothed, this.peak[b] - relax);
      this.min[b] = Math.min(smoothed, this.min[b] + relax);
      if (smoothed < floor) floor = smoothed;
      if (smoothed > ceil) ceil = smoothed;
    }
    this.avgSeeded = true;
    // Asymmetric smoothing: extremes grab fast, release slow.
    this.floorDb = this.floorDb === null ? floor : approach(this.floorDb, floor, dt);
    this.ceilDb = this.ceilDb === null ? ceil : approachCeil(this.ceilDb, ceil, dt);
    return { db: this.avg, peak: this.peak, min: this.min, floorDb: this.floorDb, ceilDb: this.ceilDb };
  }
}

function noiseBandwidthBins(window, n) {
  if (!window) return 1;
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < n; i++) {
    sum += window[i];
    squares += window[i] * window[i];
  }
  return sum > 0 ? (n * squares) / (sum * sum) : 1;
}

function approach(current, target, dt) {
  if (target <= current) return Math.max(target, current - AUTO_FAST_DB_PER_SEC * dt);
  return Math.min(target, current + AUTO_SLOW_DB_PER_SEC * dt);
}

function approachCeil(current, target, dt) {
  if (target >= current) return Math.min(target, current + AUTO_FAST_DB_PER_SEC * dt);
  return Math.max(target, current - AUTO_SLOW_DB_PER_SEC * dt);
}
