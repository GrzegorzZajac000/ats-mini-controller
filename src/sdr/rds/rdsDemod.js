// The RDS front end: FM composite → data bits. App code (not a port); its
// facts are IEC 62106's physical layer (a 57 kHz suppressed carrier, BPSK
// at 1187.5 bit/s, biphase symbols, differential coding). The prototype
// band-passed and mixed at the composite rate (a 255-tap and a 127-tap FIR
// plus cos/sin per sample, ~100 M multiply-adds a second at 266 kHz); this
// one mixes down first, so every filter after the mixer runs at ~30 kS/s:
//
// 1. FrequencyShifter at −57 kHz (the real composite as I, Q = 0): the
//    subcarrier lands at DC, its mirror at −114 kHz.
// 2. Decimator (complex) by the integer factor that lands at 24–32 kS/s;
//    its anti-alias kernel only runs at the kept instants.
// 3. 2.4 kHz FIRFilter.lowPass on I and Q: the RDS band (the shaped biphase
//    spectrum ends at 2.4 kHz) without the stereo subband's top edge (53 kHz,
//    4 kHz away) or the pilot and mono audio (38 kHz and more away).
// 4. A Costas loop for BPSK: phase error I·Q over the running power (so the
//    gain does not depend on the injection level), second order, ~30 Hz
//    loop bandwidth, its frequency clamped to ±10 Hz (the subcarrier is
//    locked to the pilot at the transmitter; what is left is the stick's
//    clock error, ~6 Hz at 100 ppm).
// 5. The biphase matched filter: the first half-bit minus the second,
//    integrated exactly at fractional positions from a prefix sum of the
//    recovered I. Early–late timing compares |MF| a quarter bit either side.
//    Biphase has a second |MF| maximum half a bit off, at about half the
//    height; on the band-limited signal it is not a resting point for this
//    loop (a clock forced there was back on the bit within half a second
//    in development; pinned in tests/unit/sdrRds.test.js), so it needs no
//    detector of its own.
// 6. Differential decoding (data bit = this symbol XOR the last): immune to
//    the Costas loop's 180° ambiguity.
// Lock: cos 2φ estimated from the matched filter on I and on Q, per bit and
// smoothed over ~32 bits. Measured after the bit integration, not on the
// 4.8 kHz-wide samples, so a weak station that still decodes reads as
// locked; on noise alone the estimate averages 0 and spreads about ±0.1.

import { Decimator, FIRFilter, FrequencyShifter } from '../dsp/filters.js';
import { BIT_RATE, SUBCARRIER_HZ } from './rdsTables.js';

const MAX_LOW_RATE = 32_000;
const LOWPASS_HZ = 2_400;
const LOOP_BANDWIDTH_HZ = 30;
const LOOP_DAMPING = 0.707;
const MAX_OFFSET_HZ = 10;
const POWER_TC_S = 0.01;
const LOCK_SMOOTHING = 1 / 32;
const LOCK_ON = 0.6;
const LOCK_OFF = 0.35;
/** Early–late spacing, in bits. */
const TIMING_SPREAD = 0.25;
/** Fraction of a bit the clock moves per unit of normalised timing error. */
const TIMING_GAIN = 0.03;
const RING = 128; // history of the recovered arms: > 1 bit + the late spread
const RING_MASK = RING - 1;

export class RdsDemod {
  /**
   * @param {number} rate composite sample rate, Hz (≥ 128 kHz)
   * @param {(bit: number) => void} onBit receives each decoded data bit
   */
  constructor(rate, onBit) {
    this.rate = rate;
    this.onBit = onBit;
    this.factor = Math.max(1, Math.ceil(rate / MAX_LOW_RATE));
    this.lowRate = rate / this.factor;

    this.shifter = new FrequencyShifter(rate, -SUBCARRIER_HZ);
    this.decimator = new Decimator(rate, this.factor);
    let taps = Math.round(this.lowRate / 480);
    if (taps % 2 === 0) taps += 1;
    this.lpI = FIRFilter.lowPass(this.lowRate, LOWPASS_HZ, taps);
    this.lpQ = FIRFilter.lowPass(this.lowRate, LOWPASS_HZ, taps);
    this.re = new Float32Array(0);
    this.im = new Float32Array(0);
    this.zeros = new Float32Array(0);

    // Second-order loop: ωn from the noise bandwidth, then the standard
    // proportional / integral gains for a unit-gain phase detector.
    const T = 1 / this.lowRate;
    const wn = (2 * LOOP_BANDWIDTH_HZ) / (LOOP_DAMPING + 1 / (4 * LOOP_DAMPING));
    this.alpha = 2 * LOOP_DAMPING * wn * T;
    this.beta = (wn * T) ** 2;
    this.maxFreq = (2 * Math.PI * MAX_OFFSET_HZ) / this.lowRate;
    this.powerK = 1 / (POWER_TC_S * this.lowRate);

    this.samplesPerBit = this.lowRate / BIT_RATE;
    this.spread = TIMING_SPREAD * this.samplesPerBit;
    this.x = new Float64Array(RING);
    this.cum = new Float64Array(RING);
    this.xq = new Float64Array(RING);
    this.cumQ = new Float64Array(RING);

    this.reset();
  }

  /** True while the Costas loop holds the subcarrier. */
  get locked() {
    return this.isLocked;
  }

  reset() {
    this.shifter.reset();
    this.decimator.reset();
    this.lpI.reset();
    this.lpQ.reset();
    this.cos = 1;
    this.sin = 0;
    this.freq = 0;
    this.power = 0;
    this.lockMetric = 0;
    this.isLocked = false;
    this.x.fill(0);
    this.cum.fill(0);
    this.xq.fill(0);
    this.cumQ.fill(0);
    this.n = 0; // recovered samples so far (absolute index)
    this.tau = this.samplesPerBit; // where the next bit ends
    this.lastSymbol = 0;
  }

  /** @param {Float32Array} composite the FM discriminator output at `rate` */
  process(composite) {
    const len = composite.length;
    if (this.re.length < len) {
      this.re = new Float32Array(len);
      this.im = new Float32Array(len);
      this.zeros = new Float32Array(len);
    }
    const re = this.re.subarray(0, len);
    const im = this.im.subarray(0, len);
    this.shifter.processBlock(composite, this.zeros, re, im);
    const { I, Q } = this.decimator.process(re, im);

    const lpI = this.lpI;
    const lpQ = this.lpQ;
    const alpha = this.alpha;
    const beta = this.beta;
    const maxFreq = this.maxFreq;
    const powerK = this.powerK;
    let cos = this.cos;
    let sin = this.sin;
    let freq = this.freq;
    let power = this.power;

    for (let i = 0; i < I.length; i++) {
      const bi = lpI.process(I[i]);
      const bq = lpQ.process(Q[i]);
      // Rotate by −θ.
      const zi = bi * cos + bq * sin;
      const zq = bq * cos - bi * sin;

      const p = zi * zi + zq * zq;
      power += powerK * (p - power);
      const norm = power > 1e-20 ? 1 / power : 0;
      let err = zi * zq * norm;
      if (err > 1) err = 1;
      else if (err < -1) err = -1;

      freq += beta * err;
      if (freq > maxFreq) freq = maxFreq;
      else if (freq < -maxFreq) freq = -maxFreq;
      // θ += step, as a phasor: the step is far below 0.01 rad, where the
      // two-term series is exact to float precision.
      const step = freq + alpha * err;
      const s2 = step * step;
      const dc = 1 - s2 / 2;
      const ds = step - (step * s2) / 6;
      const nc = cos * dc - sin * ds;
      const ns = sin * dc + cos * ds;
      const fix = (3 - (nc * nc + ns * ns)) / 2;
      cos = nc * fix;
      sin = ns * fix;

      this.pushSample(zi, zq);
    }

    this.cos = cos;
    this.sin = sin;
    this.freq = freq;
    this.power = power;
  }

  pushSample(i, q) {
    const n = this.n;
    const at = n & RING_MASK;
    const next = (n + 1) & RING_MASK;
    this.x[at] = i;
    this.cum[next] = this.cum[at] + i;
    this.xq[at] = q;
    this.cumQ[next] = this.cumQ[at] + q;
    this.n = n + 1;
    while (this.tau + this.spread < this.n) this.decideBit();
  }

  // The integral of the zero-order-held samples (x, with prefix sums cum)
  // from the start to t.
  static integral(x, cum, t) {
    const k = Math.floor(t);
    const at = k & RING_MASK;
    return cum[at] + (t - k) * x[at];
  }

  // Biphase matched filter over the bit that ends at t: first half − second
  // half. On Q (the quadrature arm) only for the lock estimate.
  matched(t, quadrature = false) {
    const L = this.samplesPerBit;
    const x = quadrature ? this.xq : this.x;
    const cum = quadrature ? this.cumQ : this.cum;
    return 2 * RdsDemod.integral(x, cum, t - L / 2) - RdsDemod.integral(x, cum, t - L) - RdsDemod.integral(x, cum, t);
  }

  decideBit() {
    const L = this.samplesPerBit;
    const tau = this.tau;
    const on = this.matched(tau);
    const early = Math.abs(this.matched(tau - this.spread));
    const late = Math.abs(this.matched(tau + this.spread));

    const symbol = on > 0 ? 1 : 0;
    this.onBit(symbol ^ this.lastSymbol);
    this.lastSymbol = symbol;

    const onQ = this.matched(tau, true);
    const energy = on * on + onQ * onQ;
    if (energy > 0) this.lockMetric += LOCK_SMOOTHING * ((on * on - onQ * onQ) / energy - this.lockMetric);
    if (!this.isLocked && this.lockMetric > LOCK_ON) this.isLocked = true;
    else if (this.isLocked && this.lockMetric < LOCK_OFF) this.isLocked = false;

    // Late (past the true bit end): the late window loses more than the
    // early one, the error goes negative and the next bit end comes sooner.
    const sum = early + late;
    const error = sum > 0 ? (late - early) / sum : 0;
    this.tau = tau + L * (1 + TIMING_GAIN * error);
  }
}
