// Ported from dbdexter-dev/meteor_demod (MIT licence) dsp/timing.c, dsp/timing.h @bf8f6eb.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as a factory (no globals, the dual-slot state an instance field); retime() takes the quadrature value directly; reset() added.
//
// Mueller and Müller symbol timing on the quadrature branch: a phase that
// advances `freq` per filter sub-step and fires a symbol at 2π (QPSK) or at
// π and 2π (OQPSK: the in-phase then the quadrature instant), a
// proportional-integral loop on the M&M error, and the symbol frequency kept
// within ±2^−12 of its nominal value.

const FREQ_DEV_EXP = 12;
const TWO_PI = 2 * Math.PI;

// sgn(prev)·q − sgn(q)·prev, sgn(0) = 1 (timing.c mm_err).
class Timing {
  constructor(symFreq, bw) {
    const damp = 1;
    const denom = 1 + 2 * damp * bw + bw * bw;
    this.centre = symFreq;
    this.maxDev = symFreq / (1 << FREQ_DEV_EXP);
    this.alpha = (4 * damp * bw) / denom;
    this.beta = (4 * bw * bw) / denom;
    this.freq = symFreq;
    this.phase = 0;
    this.prev = 0;
    this.state = 1;
  }

  /** One sub-step; true when a symbol instant was reached. */
  advance() {
    this.phase += this.freq;
    return this.phase >= TWO_PI;
  }

  /** One sub-step; 1 at the in-phase instant (π), 2 at the quadrature one (2π), else 0. */
  advanceDual() {
    this.phase += this.freq;
    const state = this.state;
    if (this.phase >= state * Math.PI) {
      this.state = state === 1 ? 2 : 1;
      return state;
    }
    return 0;
  }

  /** Updates the estimate with this symbol's quadrature value. */
  retime(q) {
    const prev = this.prev;
    const error = (prev < 0 ? -q : q) - (q < 0 ? -prev : prev);
    this.prev = q;
    this.phase -= TWO_PI + this.alpha * error;
    let delta = this.freq - this.centre - this.beta * error;
    const max = this.maxDev;
    delta = delta > max ? max : delta < -max ? -max : delta;
    this.freq = this.centre + delta;
  }

  reset() {
    this.phase = 0;
    this.prev = 0;
    this.state = 1;
    this.freq = this.centre;
  }
}

/**
 * @param {{ symFreq: number, bw: number }} options `symFreq` in radians per
 * filter sub-step (2π · symbol rate / (sample rate · interpolation)).
 */
export function createTiming({ symFreq, bw }) {
  return new Timing(symFreq, bw);
}
