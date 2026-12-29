// Ported from dbdexter-dev/meteor_demod (MIT licence) dsp/filter.c, dsp/filter.h @bf8f6eb.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as a factory (no globals, no malloc), the delay line doubled so a window is contiguous, scale() added so the demodulator can rescale its input without a glitch.
//
// An interpolating root-raised-cosine FIR filter: `interp` phases of
// `2·order + 1` taps each, cut from one Hamming-windowed RRC prototype of
// `taps · interp` stages at `osf · interp` stages per symbol. push() feeds an
// input sample; get(phase) writes that phase's output to .re / .im.

/** RRC prototype stage `stage` of `taps` at `osf` stages per symbol (filter.c rrc_coeff, Hamming-windowed). */
function rrcCoeff(stage, taps, osf, alpha) {
  const norm = 2.0 / 5.0;
  const order = (taps - 1) / 2;
  if (order === stage) return norm * (1 - alpha + (4 * alpha) / Math.PI);
  const t = Math.abs(order - stage) / osf;
  let coeff = Math.sin(Math.PI * t * (1 - alpha)) + 4 * alpha * t * Math.cos(Math.PI * t * (1 + alpha));
  const interm = Math.PI * t * (1 - (4 * alpha * t) * (4 * alpha * t));
  coeff *= 0.42 - 0.5 * Math.cos((2 * Math.PI * stage) / (taps - 1)) + 0.08 * Math.cos((4 * Math.PI * stage) / (taps - 1));
  return (coeff / interm) * norm;
}

/**
 * The polyphase coefficients (filter.c filter_init_rrc): phase j's taps sit
 * at [j·size, (j + 1)·size), tap i being prototype stage i·interp + j.
 * @returns {Float32Array} interp · (2·order + 1) values
 */
export function rrcTaps(order, osf, alpha, interp) {
  const taps = order * 2 + 1;
  const out = new Float32Array(taps * interp);
  for (let j = 0; j < interp; j++) {
    for (let i = 0; i < taps; i++) out[j * taps + i] = rrcCoeff(i * interp + j, taps * interp, osf * interp, alpha);
  }
  return out;
}

class RrcFilter {
  constructor(order, osf, alpha, interp) {
    this.coeffs = rrcTaps(order, osf, alpha, interp);
    this.c64 = Float64Array.from(this.coeffs);
    this.size = order * 2 + 1;
    this.interp = interp;
    // Interleaved re, im; each sample is written twice (k and k + size), so
    // the window from the oldest sample, mem[2·idx .. 2·(idx + size)), never wraps.
    this.mem = new Float64Array(4 * this.size);
    this.idx = 0;
    this.re = 0;
    this.im = 0;
  }

  push(re, im) {
    const mem = this.mem;
    const a = 2 * this.idx;
    const b = a + 2 * this.size;
    mem[a] = re;
    mem[a + 1] = im;
    mem[b] = re;
    mem[b + 1] = im;
    const next = this.idx + 1;
    this.idx = next === this.size ? 0 : next;
  }

  get(phase) {
    const mem = this.mem;
    const c64 = this.c64;
    let j = (this.interp - phase - 1) * this.size;
    let re = 0;
    let im = 0;
    for (let i = 2 * this.idx, end = i + 2 * this.size; i < end; i += 2, j++) {
      const c = c64[j];
      re += mem[i] * c;
      im += mem[i + 1] * c;
    }
    this.re = re;
    this.im = im;
  }

  /** Multiplies the delay line by `g` (an input rescale that keeps the filtered output continuous). */
  scale(g) {
    const mem = this.mem;
    for (let i = 0; i < mem.length; i++) mem[i] *= g;
  }

  reset() {
    this.mem.fill(0);
    this.idx = 0;
    this.re = 0;
    this.im = 0;
  }
}

/**
 * @param {{ order: number, osf: number, alpha: number, interp: number }} options
 */
export function createRrcFilter({ order, osf, alpha, interp }) {
  return new RrcFilter(order, osf, alpha, interp);
}
