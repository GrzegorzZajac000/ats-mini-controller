// App code (not a port).
// The hidden IQ channel a decoder reads:
// the capture block the VFOs read (corrected, decimated), shifted so
// the target sits at DC and decimated to the decoder's own rate, with the
// app's FrequencyShifter and Decimator. Not a VFO: never heard, never in
// MAX_VFOS or sdrVfos, never stored; it never moves the capture.
//
// The cost budget is ≤ 0.6× of an NFM VFO: one Decimator over the whole factor costs ~8
// multiply-adds per input sample and channel (its kernel grows with the
// factor), as much as the VFO itself. So the factor is split: a cheap
// first stage by M (the kernel of a third-order CIC, three cascaded
// M-sample boxcars, as a plain FIR evaluated at the kept instants: ~3 per
// input sample, and no integrator drift in floats), then the Decimator by
// the rest at R/M. The CIC's nulls sit on the alias bands; with the second
// factor ≥ 8 the passband is under 1/16 of R/M, so every alias band is
// held at least ~70 dB down, and its droop at the passband edge is under
// 0.1 dB.
import { Decimator, FrequencyShifter } from '../dsp/filters.js';

/** The integer factor that keeps the output at or above the rate asked for. */
function factorFor(sampleRate, outRateHz) {
  return Math.max(1, Math.floor(sampleRate / outRateHz));
}

/**
 * [first-stage factor, Decimator factor]: the largest first stage that
 * divides the whole factor and leaves the Decimator ≥ 8 (the rate asked for
 * comes out exactly); none when the factor is small; without a divisor
 * (a prime factor of 32 or more) the product falls a little short of the
 * whole factor, so the output rate is a little above the rate asked for.
 */
function splitFactor(total) {
  for (let m = Math.floor(total / 8); m > 1; m--) if (total % m === 0) return [m, total / m];
  // When that finds no divisor (e.g. 25 = 2.4 MS/s → 96 kS/s for AIS):
  // take the largest divisor up to √total, so 25 → [5, 5] (0.89× → 0.50× of an NFM VFO).
  for (let m = Math.floor(Math.sqrt(total)); m > 1; m--) if (total % m === 0) return [m, total / m];
  if (total >= 32) {
    const m = Math.floor(total / 8);
    return [m, Math.floor(total / m)];
  }
  return [1, total];
}

/** Three cascaded M-boxcars as one kernel (length 3M − 2), summing to 1. */
function cic3Kernel(m) {
  let k = new Float64Array(m).fill(1);
  for (let pass = 1; pass < 3; pass++) {
    const next = new Float64Array(k.length + m - 1);
    for (let i = 0; i < k.length; i++) for (let j = 0; j < m; j++) next[i + j] += k[i];
    k = next;
  }
  const sum = m * m * m;
  return Float32Array.from(k, v => v / sum);
}

/** Decimate I and Q by M through the CIC3 kernel (a doubled delay line: no wrap in the inner loop). */
class Cic3Decimator {
  constructor(m) {
    this.m = m;
    this.kernel = cic3Kernel(m);
    const len = this.kernel.length;
    this.lineI = new Float32Array(len * 2);
    this.lineQ = new Float32Array(len * 2);
    this.pos = 0;
    this.counter = 0;
    this.outI = new Float32Array(0);
    this.outQ = new Float32Array(0);
  }

  reset() {
    this.lineI.fill(0);
    this.lineQ.fill(0);
    this.pos = 0;
    this.counter = 0;
  }

  process(I, Q) {
    const n = I.length;
    const cap = Math.ceil(n / this.m) + 1;
    if (this.outI.length < cap) {
      this.outI = new Float32Array(cap);
      this.outQ = new Float32Array(cap);
    }
    const { kernel, lineI, lineQ, m, outI, outQ } = this;
    const len = kernel.length;
    let pos = this.pos;
    let counter = this.counter;
    let out = 0;
    for (let i = 0; i < n; i++) {
      // Newest sample at pos (and its twin at pos + len): the window
      // [pos, pos + len) holds the last len samples, newest first.
      pos = pos === 0 ? len - 1 : pos - 1;
      lineI[pos] = lineI[pos + len] = I[i];
      lineQ[pos] = lineQ[pos + len] = Q[i];
      if (++counter < m) continue;
      counter = 0;
      let accI = 0;
      let accQ = 0;
      for (let k = 0; k < len; k++) {
        accI += kernel[k] * lineI[pos + k];
        accQ += kernel[k] * lineQ[pos + k];
      }
      outI[out] = accI;
      outQ[out] = accQ;
      out++;
    }
    this.pos = pos;
    this.counter = counter;
    return { I: outI.subarray(0, out), Q: outQ.subarray(0, out) };
  }
}

export class DecoderChannel {
  /**
   * @param {{ sampleRate: number, offsetHz: number, outRateHz: number, bwHz?: number }} options
   * `offsetHz` is the target's distance from the capture centre; the
   * output rate is sampleRate / an integer factor, never below outRateHz.
   * The channel filter is the decimator's (0.45 of the output rate); bwHz
   * is kept for the caller's capture-edge test.
   */
  constructor({ sampleRate, offsetHz, outRateHz, bwHz = null }) {
    this.outRateHz = outRateHz;
    this.bwHz = bwHz;
    this.sampleRate = sampleRate;
    this.offsetHz = offsetHz;
    this.shifter = new FrequencyShifter(sampleRate, -offsetHz);
    this.buildDecimation();
    this.shiftI = new Float32Array(0);
    this.shiftQ = new Float32Array(0);
    // process()'s answer, reused: borrowed until the next call.
    this.out = { I: null, Q: null, rate: sampleRate / this.factor };
  }

  /** The output rate now. */
  get rate() {
    return this.sampleRate / this.factor;
  }

  /** A new capture rate: the decimator is rebuilt and the shifter's step follows. */
  setSampleRate(hz) {
    if (hz === this.sampleRate) return;
    this.sampleRate = hz;
    this.shifter.setFrequency(hz, -this.offsetHz);
    this.buildDecimation();
    this.out.rate = hz / this.factor;
  }

  /** A new offset from the centre: only the shifter's step changes. */
  setOffset(hz) {
    if (hz === this.offsetHz) return;
    this.offsetHz = hz;
    this.shifter.setFrequency(this.sampleRate, -hz);
  }

  buildDecimation() {
    const [m, d] = splitFactor(factorFor(this.sampleRate, this.outRateHz));
    this.factor = m * d;
    this.pre = m > 1 ? new Cic3Decimator(m) : null;
    this.decimator = new Decimator(this.sampleRate / m, d);
  }

  reset() {
    this.shifter.reset();
    this.pre?.reset();
    this.decimator.reset();
  }

  /**
   * One capture block in (read only), the target's baseband out:
   * `{ I, Q, rate }`, borrowed until the next process(). Nothing is
   * allocated once the scratch has grown to the block size.
   */
  process(I, Q) {
    const n = I.length;
    if (this.shiftI.length < n) {
      this.shiftI = new Float32Array(n);
      this.shiftQ = new Float32Array(n);
    }
    const sI = n === this.shiftI.length ? this.shiftI : this.shiftI.subarray(0, n);
    const sQ = n === this.shiftQ.length ? this.shiftQ : this.shiftQ.subarray(0, n);
    this.shifter.processBlock(I, Q, sI, sQ);
    const p = this.pre ? this.pre.process(sI, sQ) : { I: sI, Q: sQ };
    const d = this.decimator.process(p.I, p.Q);
    this.out.I = d.I;
    this.out.Q = d.Q;
    return this.out;
  }
}
