// Ported from dbdexter-dev/meteor_demod (MIT licence) demod.c, demod.h @bf8f6eb.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as a factory over blocks of float IQ (no globals); symbols go to an Int8 soft-symbol ring; added an input prescale that keeps the ported AGC near unit gain, a fourth-power FFT coarse carrier acquisition (Proakis, "Digital Communications", M-th power carrier recovery) in place of the slow unlocked sweep, a ±5 kHz carrier range (the port's 0.3 rad/symbol is ±3.4 kHz), the RRC cut to 4 symbols either side (CPU budget B66), lock bookkeeping and state().
//
// The `meteor` demodulator:
// complex baseband at any rate ≥ 2 samples a symbol → interpolating RRC
// (rrc.js) → AGC (agc.js) → carrier loop (pll.js) → symbol timing
// (timing.js) → one soft pair (I, Q) a symbol into a ring the frame
// decoder reads. The constants marked "from the port" are meteor_demod's.

import { FFT } from '../../dsp/fft.js';
import { AGC_TARGET, createAgc } from './agc.js';
import { createRrcFilter } from './rrc.js';
import { createPll } from './pll.js';
import { createTiming } from './timing.js';

/** The modes the demodulator takes (symbol rate and RRC roll-off from the port: demod.h SYM_RATE, RRC_ALPHA). */
export const MODES = Object.freeze({
  qpsk72: Object.freeze({ oqpsk: false, symbolRateHz: 72_000 }),
  oqpsk72: Object.freeze({ oqpsk: true, symbolRateHz: 72_000 }),
});

// From the port (demod.h).
const RRC_ALPHA = 0.6;
const RRC_ORDER = 32;
// Own: the RRC spans at most RRC_SPAN_SYMBOLS either side (the port's 32
// taps either side are 15 symbols at 150 kS/s; α = 0.6 has decayed long before).
const RRC_SPAN_SYMBOLS = 4;
const INTERP_FACTOR = 5;
const SYM_BW = 0.00005;
const PLL_BW = 1;

/** Engineering constant (own): the carrier range, Doppler (±3.5 kHz at 137 MHz) plus the tuning error. */
export const FREQ_MAX_HZ = 5_000;
/** An ideal symbol component's soft value: AGC_TARGET/√2 maps here (own). */
export const SOFT_NOMINAL = 64;
const SOFT_SCALE = SOFT_NOMINAL / (AGC_TARGET / Math.SQRT2);

// Coarse acquisition (own engineering constants): z⁴ of the filtered signal
// at half the input rate, ACQ_FFTS power spectra of ACQ_N points summed, the
// peak (parabola-refined) read as four times the carrier offset. Retried
// when the loop has not locked ACQ_RETRY_S after an estimate.
const ACQ_N = 2048;
const ACQ_FFTS = 6;
const ACQ_RETRY_S = 0.5;
// The input prescale (own): the AGC gain is kept within these bounds by
// moving the scale to the input (the filter and the AGC's bias rescaled with it).
const GAIN_HIGH = 4;
const GAIN_LOW = 0.25;

/**
 * The soft-symbol ring (the frame decoder reads it): Int8 pairs [I0, Q0, I1, Q1, …], one
 * pair a symbol, clamped to ±127; positive = positive component after
 * carrier and phase recovery. When full, the oldest pairs are dropped.
 * @param {number} [capacityBytes] even
 */
export function createSoftRing(capacityBytes = 1 << 18) {
  const cap = capacityBytes & ~1;
  const buf = new Int8Array(cap);
  let head = 0; // next write
  let count = 0;
  const clamp = v => {
    const r = Math.round(v);
    return r > 127 ? 127 : r < -127 ? -127 : r;
  };
  const ring = {
    dropped: 0,
    capacity: cap,
    write(i, q) {
      buf[head] = clamp(i);
      buf[head + 1] = clamp(q);
      head += 2;
      if (head === cap) head = 0;
      if (count === cap) ring.dropped += 2;
      else count += 2;
    },
    available: () => count,
    /** Moves up to `max` bytes (rounded down to whole pairs) into `out`; returns how many. */
    read(out, max = out.length) {
      const n = Math.min(count, max & ~1);
      let tail = head - count;
      if (tail < 0) tail += cap;
      const first = Math.min(n, cap - tail);
      out.set(buf.subarray(tail, tail + first), 0);
      if (n > first) out.set(buf.subarray(0, n - first), first);
      count -= n;
      return n;
    },
    reset() {
      head = 0;
      count = 0;
      ring.dropped = 0;
    },
  };
  return ring;
}

function resolveMode(mode) {
  if (typeof mode === 'string') {
    const m = MODES[mode];
    if (!m) throw new Error(`meteor demod: unknown mode ${mode}`);
    return m;
  }
  if (!mode || typeof mode.oqpsk !== 'boolean' || !(mode.symbolRateHz > 0)) throw new Error('meteor demod: bad mode');
  return mode;
}

/**
 * @param {{ rateHz: number, mode?: string | { oqpsk: boolean, symbolRateHz: number }, ring: ReturnType<typeof createSoftRing> }} options
 */
export function createMeteorDemod({ rateHz, mode = 'qpsk72', ring }) {
  if (!(rateHz > 0)) throw new Error('meteor demod: rateHz');
  const agc = createAgc();
  const fft = FFT.ofLength(ACQ_N);
  const acqRe = new Float32Array(ACQ_N);
  const acqIm = new Float32Array(ACQ_N);
  const outRe = new Float32Array(ACQ_N);
  const outIm = new Float32Array(ACQ_N);
  const acqPow = new Float64Array(ACQ_N);
  let m;
  let rrc;
  let pll;
  let timing;
  let stepsPerSymbol; // mixer steps a symbol: 1 (QPSK) or 2 (OQPSK)
  let symRate;
  let pre = 0; // 0 = not set yet
  let acquiring;
  let acqFill;
  let acqCount;
  let acqSkip;
  let sinceEstimate;
  let retrySymbols;
  let inphase = 0;
  let symbols = 0;
  let lockLost = 0;
  let wasLocked = false;

  function build(next) {
    m = resolveMode(next);
    symRate = m.symbolRateHz;
    stepsPerSymbol = m.oqpsk ? 2 : 1;
    const multiplier = m.oqpsk ? 1 : 2; // demod.c: the PLL bandwidth per mode
    rrc = createRrcFilter({ order: Math.min(RRC_ORDER, Math.ceil((RRC_SPAN_SYMBOLS * rateHz) / symRate)), osf: rateHz / symRate, alpha: RRC_ALPHA, interp: INTERP_FACTOR });
    pll = createPll({ bw: (2 * Math.PI * PLL_BW) / (multiplier * symRate), oqpsk: m.oqpsk, freqMax: (2 * Math.PI * FREQ_MAX_HZ) / symRate, sweep: false });
    timing = createTiming({ symFreq: (2 * Math.PI * symRate) / (rateHz * INTERP_FACTOR), bw: SYM_BW / INTERP_FACTOR });
    retrySymbols = Math.round(ACQ_RETRY_S * symRate);
    restart();
  }

  function restart() {
    rrc.reset();
    pll.reset();
    timing.reset();
    agc.reset();
    pre = 0;
    acquiring = true;
    acqFill = 0;
    acqCount = 0;
    acqSkip = 0;
    acqPow.fill(0);
    sinceEstimate = 0;
    inphase = 0;
    symbols = 0;
    lockLost = 0;
    wasLocked = false;
  }

  /** The summed z⁴ spectrum's peak → the loop's oscillator. */
  function estimate() {
    const fa = rateHz / 2;
    const limit = Math.min(ACQ_N / 2 - 2, Math.floor((4 * FREQ_MAX_HZ * ACQ_N) / fa));
    let best = 0;
    let bestP = -1;
    for (let k = -limit; k <= limit; k++) {
      const p = acqPow[(k + ACQ_N) % ACQ_N];
      if (p > bestP) {
        bestP = p;
        best = k;
      }
    }
    const pm = acqPow[(best - 1 + ACQ_N) % ACQ_N];
    const pp = acqPow[(best + 1 + ACQ_N) % ACQ_N];
    const den = pm - 2 * bestP + pp;
    const delta = den < 0 ? (0.5 * (pm - pp)) / den : 0;
    const carrierHz = ((best + delta) * fa) / ACQ_N / 4;
    pll.setFreq((2 * Math.PI * carrierHz) / (stepsPerSymbol * symRate));
    acqPow.fill(0);
    acqCount = 0;
    acquiring = false;
    sinceEstimate = 0;
  }

  function acquire(re, im) {
    // z⁴ of the filtered sample at half the input rate.
    if ((acqSkip ^= 1) === 0) return;
    const r2 = re * re - im * im;
    const i2 = 2 * re * im;
    acqRe[acqFill] = r2 * r2 - i2 * i2;
    acqIm[acqFill] = 2 * r2 * i2;
    acqFill += 1;
    if (acqFill < ACQ_N) return;
    acqFill = 0;
    fft.transform(acqRe, acqIm, outRe, outIm);
    for (let k = 0; k < ACQ_N; k++) acqPow[k] += outRe[k] * outRe[k] + outIm[k] * outIm[k];
    acqCount += 1;
    if (acqCount >= ACQ_FFTS) estimate();
  }

  function setPrescale(I, Q, n) {
    let e = 0;
    for (let k = 0; k < n; k++) e += I[k] * I[k] + Q[k] * Q[k];
    if (!(e > 0)) return;
    const rms = Math.sqrt(e / n);
    // The filter's white-noise gain on one phase, so the AGC starts near unit gain.
    let g = 0;
    for (let i = 0; i < rrc.size; i++) g += rrc.coeffs[i] * rrc.coeffs[i];
    pre = AGC_TARGET / (rms * Math.sqrt(g));
  }

  function rebalance() {
    const g = agc.gain;
    if (!(g > GAIN_HIGH || (g < GAIN_LOW && g > 0))) return;
    pre *= g;
    rrc.scale(g);
    agc.scaleBias(g);
    agc.gain = 1;
  }

  function onSymbol(re, im) {
    ring.write(re * SOFT_SCALE, im * SOFT_SCALE);
    symbols += 1;
    if (pll.locked) {
      wasLocked = true;
      sinceEstimate = 0;
    } else {
      if (wasLocked) {
        wasLocked = false;
        lockLost += 1;
      }
      if (!acquiring && ++sinceEstimate > retrySymbols) {
        acquiring = true;
        acqFill = 0;
      }
    }
  }

  function process(I, Q, n = I.length) {
    const written = symbols;
    if (pre === 0) setPrescale(I, Q, n);
    if (pre === 0) return 0;
    // Locals: the closure's `let` slots are re-read on every use otherwise.
    const interp = INTERP_FACTOR;
    const g = pre;
    const r = rrc;
    const a = agc;
    const p = pll;
    const t = timing;
    let ip = inphase; // a closure double written every symbol would be boxed
    if (!m.oqpsk) {
      for (let k = 0; k < n; k++) {
        r.push(I[k] * g, Q[k] * g);
        if (acquiring) {
          r.get(0);
          acquire(r.re, r.im);
        }
        for (let i = 0; i < interp; i++) {
          if (!t.advance()) continue;
          r.get(i);
          a.apply(r.re, r.im);
          p.mix(a.re, a.im);
          const re = p.re;
          const im = p.im;
          t.retime(im);
          p.update(re, im);
          onSymbol(re, im);
        }
      }
    } else {
      for (let k = 0; k < n; k++) {
        r.push(I[k] * g, Q[k] * g);
        if (acquiring) {
          r.get(0);
          acquire(r.re, r.im);
        }
        for (let i = 0; i < interp; i++) {
          const slot = t.advanceDual();
          if (slot === 0) continue;
          r.get(i);
          a.apply(r.re, r.im);
          if (slot === 1) {
            ip = p.mixI(a.re, a.im);
          } else {
            const quad = p.mixQ(a.re, a.im);
            t.retime(quad);
            p.update(ip, quad);
            onSymbol(ip, quad);
          }
        }
      }
    }
    inphase = ip;
    rebalance();
    return symbols - written;
  }

  build(mode);

  return {
    process,
    setMode(next) {
      build(next);
    },
    reset() {
      restart();
    },
    get mode() {
      return m;
    },
    state() {
      return {
        locked: pll.locked,
        everLocked: pll.lockedOnce,
        acquiring,
        freqOffsetHz: (pll.freq * stepsPerSymbol * symRate) / (2 * Math.PI),
        symbolRateHz: (timing.freq * rateHz * INTERP_FACTOR) / (2 * Math.PI),
        gain: agc.gain * pre,
        lockLost,
        symbols,
      };
    },
  };
}
