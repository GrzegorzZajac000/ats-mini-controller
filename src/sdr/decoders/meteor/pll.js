// Ported from dbdexter-dev/meteor_demod (MIT licence) dsp/pll.c, dsp/pll.h, dsp/sincos.c, dsp/sincos.h @bf8f6eb.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as a factory (no globals, the up/down sweep direction an instance field); the fixed-point sine kept with explicit int16 wrapping; the mixer output goes to .re / .im; setFreq() added for the demodulator's coarse acquisition, and the unlocked sweep made optional (`sweep`).
//
// The carrier loop: a second-order decision-directed QPSK Costas loop
// (error = tanh(I)·Q − tanh(Q)·I, from a 32-entry integer tanh table), its
// local oscillator, and a lock detector on the smoothed |error|. `freq` is
// in radians per mixer step: one step a symbol for QPSK, two (I, then Q)
// for OQPSK, whose range is therefore halved.

const ERR_POLE = 0.001;
const M_1_SQRT2 = 0.7071067811865475;
const TWO_PI = 2 * Math.PI;
// The lock detector's thresholds on the smoothed |error| (AGC_TARGET scale).
const LOCK_BELOW = 85;
const UNLOCK_ABOVE = 105;
const SWEEP_STEP = 0.000001;

// sincos.c: a fixed-point sine over a 16-bit phase.
const Q_SHIFT = 14;
const QN = 14;
const FA = 1 << Q_SHIFT;
const FB = Math.trunc((2 - 3.14159 / 4) * (1 << Q_SHIFT));
const FC = FB - (1 << Q_SHIFT);

export function fastSin(fx) {
  // int16 phase: a full turn is 65 536 (the C cast wraps the same way).
  let x = (Math.trunc((fx * 0x10000) / TWO_PI) << 16) >> 16;
  const sign = x;
  x = (((x & ~(1 << (QN + 1))) << 16) >> 16) - (1 << QN);
  const x2 = (x * x) >> (2 * QN - Q_SHIFT);
  let y = FB - ((x2 * FC) >> Q_SHIFT);
  y = FA - ((x2 * y) >> Q_SHIFT);
  return (sign < 0 ? -y : y) / (1 << Q_SHIFT);
}

export function fastCos(fx) {
  return fastSin(fx + Math.PI / 2);
}

const LUT_TANH = (() => {
  const t = new Float32Array(32);
  for (let i = 0; i < 32; i++) t[i] = Math.tanh(i - 16);
  return t;
})();

function lutTanh(v) {
  if (v > 15) return 1;
  if (v < -16) return -1;
  return LUT_TANH[Math.trunc(v) + 16];
}

class Pll {
  constructor(bw, oqpsk, freqMax, sweep) {
    const denom = 1 + 2 * M_1_SQRT2 * bw + bw * bw;
    this.alpha = (4 * M_1_SQRT2 * bw) / denom;
    this.beta = (4 * bw * bw) / denom;
    this.fmax = oqpsk ? freqMax / 2 : freqMax;
    this.sweep = sweep;
    this.reset();
  }

  mix(re, im) {
    const s = fastSin(-this.phase);
    const c = fastCos(-this.phase);
    this.re = re * c - im * s;
    this.im = re * s + im * c;
    this.advance();
  }

  mixI(re, im) {
    const s = fastSin(-this.phase);
    const c = fastCos(-this.phase);
    this.advance();
    return re * c - im * s;
  }

  mixQ(re, im) {
    const s = fastSin(-this.phase);
    const c = fastCos(-this.phase);
    this.advance();
    return re * s + im * c;
  }

  advance() {
    const ph = this.phase + this.freq;
    this.phase = ph >= TWO_PI ? ph - TWO_PI : ph;
  }

  update(i, q) {
    const error = lutTanh(i) * q - lutTanh(q) * i;
    this.phase = (this.phase + this.alpha * error) % TWO_PI;
    let f = this.freq + this.beta * error;
    const e = this.err * (1 - ERR_POLE) + Math.abs(error) * ERR_POLE;
    this.err = e;
    if (e < LOCK_BELOW && !this.locked) {
      this.locked = true;
      this.lockedOnce = true;
    } else if (e > UNLOCK_ABOVE && this.locked) {
      this.locked = false;
    }
    const fmax = this.fmax;
    if (!this.locked && this.sweep) f += SWEEP_STEP * this.updown;
    this.updown = f >= fmax ? -1 : f <= -fmax ? 1 : this.updown;
    this.freq = f > fmax ? fmax : f < -fmax ? -fmax : f;
  }

  /** Puts the oscillator on `f` radians per mixer step (clamped to the range). */
  setFreq(f) {
    const fmax = this.fmax;
    this.freq = f > fmax ? fmax : f < -fmax ? -fmax : f;
  }

  reset() {
    this.phase = 0;
    this.err = 1000;
    this.updown = 1;
    this.freq = 0;
    this.locked = false;
    this.lockedOnce = false;
    this.re = 0;
    this.im = 0;
  }
}

/**
 * @param {{ bw: number, oqpsk: boolean, freqMax: number, sweep?: boolean }} options
 * `bw` the loop bandwidth (pll.c's pll_init), `freqMax` the carrier range in
 * radians per symbol (halved inside for OQPSK).
 */
export function createPll({ bw, oqpsk, freqMax, sweep = true }) {
  return new Pll(bw, oqpsk, freqMax, sweep);
}
