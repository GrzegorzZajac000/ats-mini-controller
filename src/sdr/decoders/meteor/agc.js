// Ported from dbdexter-dev/meteor_demod (MIT licence) dsp/agc.c, dsp/agc.h @bf8f6eb.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as a factory (no globals); the output goes to .re / .im; reset() and a settable gain added.
//
// Automatic gain control on the filter output: a slow DC-bias remover, then
// a gain that walks the output magnitude towards AGC_TARGET.

/** The magnitude the AGC aims for; the loop constants downstream are scaled to it. */
export const AGC_TARGET = 190;
const BIAS_POLE = 0.001;
const GAIN_POLE = 0.0001;

class Agc {
  constructor() {
    this.reset();
  }

  apply(re, im) {
    this.biasRe = this.biasRe * (1 - BIAS_POLE) + BIAS_POLE * re;
    this.biasIm = this.biasIm * (1 - BIAS_POLE) + BIAS_POLE * im;
    const g = this.gain;
    const r = (re - this.biasRe) * g;
    const i = (im - this.biasIm) * g;
    const next = g + GAIN_POLE * (AGC_TARGET - Math.sqrt(r * r + i * i));
    this.gain = next > 0 ? next : 0;
    this.re = r;
    this.im = i;
  }

  /** Multiplies the remembered bias by `g` (the demodulator's input rescale). */
  scaleBias(g) {
    this.biasRe *= g;
    this.biasIm *= g;
  }

  reset() {
    this.biasRe = 0;
    this.biasIm = 0;
    this.gain = 1;
    this.re = 0;
    this.im = 0;
  }
}

export function createAgc() {
  return new Agc();
}
