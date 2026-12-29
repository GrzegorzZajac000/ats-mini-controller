// Copyright 2013 Google Inc., 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype. Only
// FIRFilter.lowPass derives from the code credited above: it is the
// Hamming-windowed sinc, normalised to unit DC gain, of Google Radio
// Receiver's getLowPassFIRCoeffs, which jtarrio/signals carries as
// makeLowPassKernel. Everything else here (the other FIR builders,
// DCBlocker, AGC, Downsampler, Deemphasis, IIRFilter, Decimator) is app
// code first written in the prototype; FrequencyShifter shares only its
// recursive-phasor technique with the signals class of that name.
// TypeScript types became JSDoc.

export class FIRFilter {
  constructor(coefficients) {
    this.coefficients = coefficients instanceof Float32Array
      ? coefficients
      : new Float32Array(coefficients);
    this.buffer = new Float32Array(this.coefficients.length);
    // pos is the index of the most recently written sample.
    this.pos = this.coefficients.length - 1;
  }

  get length() {
    return this.coefficients.length;
  }

  static lowPass(sampleRate, cutoffFreq, length) {
    const coefficients = new Float32Array(length);
    const center = Math.floor(length / 2);
    const freq = cutoffFreq / sampleRate;

    let sum = 0;

    for (let i = 0; i < length; i++) {
      if (i === center) {
        coefficients[i] = 2 * Math.PI * freq;
      } else {
        const x = i - center;
        coefficients[i] = Math.sin(2 * Math.PI * freq * x) / x;
        coefficients[i] *= 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (length - 1));
      }

      sum += coefficients[i];
    }

    for (let i = 0; i < length; i++) {
      coefficients[i] /= sum;
    }

    return new FIRFilter(coefficients);
  }

  static highPass(sampleRate, cutoffFreq, length) {
    const lpFilter = FIRFilter.lowPass(sampleRate, cutoffFreq, length);
    const coefficients = lpFilter.coefficients;
    const center = Math.floor(length / 2);

    for (let i = 0; i < length; i++) {
      coefficients[i] = -coefficients[i];
    }

    coefficients[center] += 1;

    return new FIRFilter(coefficients);
  }

  // Cosine-modulate a low-pass prototype onto the band center. The previous
  // difference-of-lowpasses construction collapsed for narrow bands (the two
  // kernels nearly cancel), leaving a non-selective ~-20 dB response.
  static bandPass(sampleRate, lowFreq, highFreq, length) {
    const center = Math.floor(length / 2);
    const halfBand = Math.abs(highFreq - lowFreq) / 2;
    const centerFreq = (lowFreq + highFreq) / 2;
    const lp = FIRFilter.lowPass(sampleRate, halfBand, length).coefficients;
    const coefficients = new Float32Array(length);

    for (let i = 0; i < length; i++) {
      coefficients[i] = 2 * lp[i] * Math.cos((2 * Math.PI * centerFreq * (i - center)) / sampleRate);
    }

    // Normalize |H| at the band center to 1; the plain coefficient sum would
    // normalize DC, which sits in the stopband here.
    let re = 0;
    let im = 0;

    for (let i = 0; i < length; i++) {
      const phase = (2 * Math.PI * centerFreq * i) / sampleRate;
      re += coefficients[i] * Math.cos(phase);
      im -= coefficients[i] * Math.sin(phase);
    }

    const mag = Math.hypot(re, im);

    if (mag > 1e-12) {
      for (let i = 0; i < length; i++) {
        coefficients[i] /= mag;
      }
    }

    return new FIRFilter(coefficients);
  }

  // Store a sample in the delay line without evaluating the kernel. Used by
  // decimators that must keep every input sample in history but only need the
  // filter output at the decimation instants (polyphase decimation).
  push(sample) {
    const len = this.coefficients.length;
    this.pos = this.pos + 1 >= len ? 0 : this.pos + 1;
    this.buffer[this.pos] = sample;
  }

  // Evaluate the kernel against the current delay-line state. No modulo: the
  // read index walks backwards from the newest sample with a branch wrap.
  compute() {
    const coeffs = this.coefficients;
    const buffer = this.buffer;
    const len = coeffs.length;

    let output = 0;
    let bufIdx = this.pos;

    for (let i = 0; i < len; i++) {
      output += coeffs[i] * buffer[bufIdx];
      bufIdx = bufIdx === 0 ? len - 1 : bufIdx - 1;
    }

    return output;
  }

  process(sample) {
    this.push(sample);
    return this.compute();
  }

  processBlock(input, output) {
    for (let i = 0; i < input.length; i++) {
      output[i] = this.process(input[i]);
    }
  }

  reset() {
    this.buffer.fill(0);
    this.pos = this.coefficients.length - 1;
  }

  getDelay() {
    return Math.floor(this.coefficients.length / 2);
  }
}

export class DCBlocker {
  // The one-pole DC blocker's -3 dB corner is Fs*(1-alpha)/(2*pi), so a fixed
  // alpha drifts up into the speech band at MS/s rates. Derive alpha from a
  // fixed corner frequency instead so the response is sample-rate independent.
  constructor(sampleRate, cornerFreq = 20) {
    this.lastInput = 0;
    this.lastOutput = 0;
    this.cornerFreq = cornerFreq;
    this.alpha = DCBlocker.alphaFor(sampleRate, cornerFreq);
  }

  static alphaFor(sampleRate, cornerFreq) {
    if (!(sampleRate > 0)) {
      return 0.995;
    }
    return Math.exp(-2 * Math.PI * cornerFreq / sampleRate);
  }

  setSampleRate(sampleRate, cornerFreq = this.cornerFreq) {
    this.cornerFreq = cornerFreq;
    this.alpha = DCBlocker.alphaFor(sampleRate, cornerFreq);
  }

  process(sample) {
    const output = sample - this.lastInput + this.alpha * this.lastOutput;
    this.lastInput = sample;
    this.lastOutput = output;
    return output;
  }

  processBlock(input, output) {
    for (let i = 0; i < input.length; i++) {
      output[i] = this.process(input[i]);
    }
  }

  reset() {
    this.lastInput = 0;
    this.lastOutput = 0;
  }
}

export class AGC {
  static REFERENCE_RATE = 48000;

  constructor(options = {}) {
    this.gain = 1;
    this.targetLevel = options.targetLevel ?? 0.5;
    // Base rates are per-sample increments tuned for the ~48 kHz audio rate; the
    // effective rates are rescaled whenever the actual processing rate is set so
    // the attack/decay time constants stay fixed regardless of sample rate.
    this.baseAttackRate = options.attackRate ?? 0.01;
    this.baseDecayRate = options.decayRate ?? 0.0001;
    this.attackRate = this.baseAttackRate;
    this.decayRate = this.baseDecayRate;
    this.maxGain = options.maxGain ?? 100;
    this.minGain = options.minGain ?? 0.01;
    // App extensions (the workspace's AGC select + Custom AGC): an enable
    // bypass, a hang timer that freezes decay briefly after loud audio, and
    // a threshold gate that holds the gain for input below it (linear; 0 =
    // off). None of these exist upstream; re-porting must keep them.
    this.enabled = options.enabled ?? true;
    this.threshold = options.threshold ?? 0;
    this.hangMs = 0;
    this.hangLeft = 0;
    this.processingRate = AGC.REFERENCE_RATE;
  }

  setSampleRate(sampleRate) {
    const scale = sampleRate > 0 ? AGC.REFERENCE_RATE / sampleRate : 1;
    this.attackRate = this.baseAttackRate * scale;
    this.decayRate = this.baseDecayRate * scale;
    if (sampleRate > 0) this.processingRate = sampleRate;
  }

  setEnabled(enabled) {
    this.enabled = enabled === true;
    if (!this.enabled) this.gain = 1;
  }

  setHangMs(ms) {
    this.hangMs = Math.max(0, ms);
    this.hangLeft = 0;
  }

  /** Custom-AGC threshold, dBFS (−120 or below disables the gate). */
  setThresholdDb(db) {
    this.threshold = db <= -120 ? 0 : Math.pow(10, db / 20);
  }

  process(sample) {
    const output = sample * this.gain;
    if (!this.enabled) return sample;
    // Below the threshold the loop holds (no pumping the noise floor up).
    if (this.threshold > 0 && Math.abs(sample) < this.threshold) return output;
    const absOutput = Math.abs(output);

    if (absOutput > this.targetLevel) {
      this.gain -= this.attackRate * (absOutput - this.targetLevel);
      this.hangLeft = Math.round((this.hangMs / 1000) * this.processingRate);
    } else if (this.hangLeft > 0) {
      this.hangLeft -= 1;
    } else {
      this.gain += this.decayRate * (this.targetLevel - absOutput);
    }

    this.gain = Math.max(this.minGain, Math.min(this.maxGain, this.gain));

    return output;
  }

  processBlock(input, output) {
    if (!this.enabled && input !== output) {
      output.set(input.subarray(0, output.length));
      return;
    }
    for (let i = 0; i < input.length; i++) {
      output[i] = this.process(input[i]);
    }
  }

  getGain() {
    return this.gain;
  }

  reset() {
    this.gain = 1;
    this.hangLeft = 0;
  }
}

export class FrequencyShifter {
  constructor(sampleRate, shiftFrequency) {
    // Rotate the local oscillator phasor by a fixed complex increment each sample
    // instead of calling Math.cos/Math.sin per sample (which dominated the block
    // at MS/s rates). The phasor is renormalised each block to bound drift.
    this.cosPhase = 1;
    this.sinPhase = 0;
    this.cosInc = 1;
    this.sinInc = 0;
    this.setFrequency(sampleRate, shiftFrequency);
  }

  setFrequency(sampleRate, shiftFrequency) {
    const increment = (2 * Math.PI * shiftFrequency) / sampleRate;
    this.cosInc = Math.cos(increment);
    this.sinInc = Math.sin(increment);
  }

  process(realIn, imagIn) {
    const real = realIn * this.cosPhase - imagIn * this.sinPhase;
    const imag = realIn * this.sinPhase + imagIn * this.cosPhase;

    this.advance();
    this.renormalize();

    return { real, imag };
  }

  advance() {
    const newCos = this.cosPhase * this.cosInc - this.sinPhase * this.sinInc;
    const newSin = this.sinPhase * this.cosInc + this.cosPhase * this.sinInc;
    this.cosPhase = newCos;
    this.sinPhase = newSin;
  }

  renormalize() {
    const mag = this.cosPhase * this.cosPhase + this.sinPhase * this.sinPhase;
    // First-order correction toward unit magnitude; cheap and stable.
    const correction = (3 - mag) / 2;
    this.cosPhase *= correction;
    this.sinPhase *= correction;
  }

  processBlock(realIn, imagIn, realOut, imagOut) {
    let cosPhase = this.cosPhase;
    let sinPhase = this.sinPhase;
    const cosInc = this.cosInc;
    const sinInc = this.sinInc;

    for (let i = 0; i < realIn.length; i++) {
      realOut[i] = realIn[i] * cosPhase - imagIn[i] * sinPhase;
      imagOut[i] = realIn[i] * sinPhase + imagIn[i] * cosPhase;

      const newCos = cosPhase * cosInc - sinPhase * sinInc;
      const newSin = sinPhase * cosInc + cosPhase * sinInc;
      cosPhase = newCos;
      sinPhase = newSin;
    }

    const mag = cosPhase * cosPhase + sinPhase * sinPhase;
    const correction = (3 - mag) / 2;
    this.cosPhase = cosPhase * correction;
    this.sinPhase = sinPhase * correction;
  }

  reset() {
    this.cosPhase = 1;
    this.sinPhase = 0;
  }
}

// Compute an odd, ratio-scaled anti-alias kernel length. A fixed 31-tap filter
// is nearly transparent when the resampling ratio is large (e.g. 43:1), so the
// whole spectrum folds into the audio band; the transition band must instead
// narrow as the ratio grows.
function antiAliasTapCount(decimationFactor, minLength) {
  let taps = Math.max(minLength, decimationFactor * 8 + 1);
  // Kernel cost is bounded by the OUTPUT rate (compute() only runs at kept
  // instants), so a generous cap is safe; the old 255 cap silently cost ~30 dB
  // of alias rejection at device rates above ~1.6 MS/s (factor > 31).
  taps = Math.min(1023, taps);
  if (taps % 2 === 0) {
    taps += 1;
  }
  return taps;
}

// Polyphase fractional interpolator geometry: 8 taps, 32 phases. The kernel is
// a Hamming-windowed sinc evaluated at (tap - 3 - frac); interpolation happens
// between history slots 3 and 4, i.e. with a fixed 3-sample group delay.
const INTERP_TAPS = 8;
const INTERP_PHASES = 32;

function buildInterpTable(cutoffNorm) {
  const table = new Float32Array(INTERP_PHASES * INTERP_TAPS);
  const c = Math.min(0.5, cutoffNorm);

  for (let p = 0; p < INTERP_PHASES; p++) {
    const frac = p / INTERP_PHASES;
    let sum = 0;

    for (let k = 0; k < INTERP_TAPS; k++) {
      const u = k - 3 - frac;
      const sinc = u === 0 ? 2 * c : Math.sin(2 * Math.PI * c * u) / (Math.PI * u);
      const window = 0.54 + 0.46 * Math.cos((Math.PI * u) / 4);
      const tap = sinc * window;
      table[p * INTERP_TAPS + k] = tap;
      sum += tap;
    }

    // Unity DC gain per phase keeps the passband flat across phases.
    for (let k = 0; k < INTERP_TAPS; k++) {
      table[p * INTERP_TAPS + k] /= sum;
    }
  }

  return table;
}

export class Downsampler {
  constructor(inputRate, outputRate, filterLength = 63) {
    this.inputRate = inputRate;
    this.outputRate = outputRate;
    this.decimCounter = 0;
    this.inputTime = 0;
    this.outputTime = 0;
    this.history = new Float32Array(INTERP_TAPS);
    this.outputBuffer = new Float32Array(0);

    // Integer-decimate as far as possible with a proper anti-alias filter,
    // then resample the small remaining (near-unity) ratio with a polyphase
    // windowed-sinc interpolator (the old 2-point linear interpolation gave
    // only 8-15 dB image rejection).
    this.decimationFactor = Math.max(1, Math.floor(inputRate / outputRate));
    this.intermediateRate = inputRate / this.decimationFactor;

    // Clamp to the smaller of the two Nyquists so the factor==1 case does
    // not pass energy above the OUTPUT Nyquist into the interpolator.
    const cutoff = 0.45 * Math.min(this.intermediateRate, this.outputRate);
    const taps = antiAliasTapCount(this.decimationFactor, filterLength);
    this.filter = FIRFilter.lowPass(inputRate, cutoff, taps);

    this.interpTable = buildInterpTable(
      (0.45 * Math.min(this.intermediateRate, this.outputRate)) / this.intermediateRate,
    );

    this.intermediatePeriod = 1.0 / this.intermediateRate;
    this.outputPeriod = 1.0 / this.outputRate;
  }

  process(input) {
    const cap = Math.ceil(input.length * this.outputRate / this.inputRate) + 2;

    if (this.outputBuffer.length < cap) {
      this.outputBuffer = new Float32Array(cap);
    }

    const output = this.outputBuffer;
    const factor = this.decimationFactor;
    const history = this.history;
    const table = this.interpTable;
    let outputIndex = 0;

    for (let i = 0; i < input.length; i++) {
      this.filter.push(input[i]);
      this.decimCounter++;

      if (this.decimCounter < factor) {
        continue;
      }

      this.decimCounter = 0;

      // Shift the decimated-sample history and append the new sample.
      for (let k = 0; k < INTERP_TAPS - 1; k++) {
        history[k] = history[k + 1];
      }

      history[INTERP_TAPS - 1] = this.filter.compute();

      const nextInputTime = this.inputTime + this.intermediatePeriod;

      while (this.outputTime < nextInputTime && outputIndex < cap) {
        const t = (this.outputTime - this.inputTime) / this.intermediatePeriod;
        const phase = Math.min(INTERP_PHASES - 1, Math.floor(t * INTERP_PHASES));
        const base = phase * INTERP_TAPS;
        let acc = 0;

        for (let k = 0; k < INTERP_TAPS; k++) {
          acc += table[base + k] * history[k];
        }

        output[outputIndex++] = acc;
        this.outputTime += this.outputPeriod;
      }

      this.inputTime = nextInputTime;
    }

    const drift = this.inputTime - this.outputTime;

    if (Math.abs(drift) > 1.0) {
      this.inputTime = 0;
      this.outputTime = 0;
    }

    return output.subarray(0, outputIndex);
  }

  getOutputRate() {
    return this.outputRate;
  }

  reset() {
    this.filter.reset();
    this.decimCounter = 0;
    this.inputTime = 0;
    this.outputTime = 0;
    this.history.fill(0);
  }
}

export class Deemphasis {
  constructor(sampleRate, timeConstant = 75e-6) {
    this.state = 0;
    this.alpha = Math.exp(-1 / (sampleRate * timeConstant));
    this.oneMinusAlpha = 1 - this.alpha;
  }

  setTimeConstant(sampleRate, timeConstant) {
    this.alpha = Math.exp(-1 / (sampleRate * timeConstant));
    this.oneMinusAlpha = 1 - this.alpha;
  }

  process(sample) {
    this.state = sample * this.oneMinusAlpha + this.state * this.alpha;
    return this.state;
  }

  processBlock(input, output) {
    let state = this.state;
    const alpha = this.alpha;
    const oneMinusAlpha = this.oneMinusAlpha;

    for (let i = 0; i < input.length; i++) {
      state = input[i] * oneMinusAlpha + state * alpha;
      output[i] = state;
    }

    this.state = state;
  }

  reset() {
    this.state = 0;
  }
}

export class IIRFilter {
  constructor(b, a) {
    this.b = b instanceof Float32Array ? b : new Float32Array(b);
    this.a = a instanceof Float32Array ? a : new Float32Array(a);
    this.xHistory = new Float32Array(this.b.length);
    this.yHistory = new Float32Array(this.a.length);
  }

  process(sample) {
    for (let i = this.xHistory.length - 1; i > 0; i--) {
      this.xHistory[i] = this.xHistory[i - 1];
    }

    this.xHistory[0] = sample;

    let output = 0;

    for (let i = 0; i < this.b.length; i++) {
      output += this.b[i] * this.xHistory[i];
    }

    for (let i = 1; i < this.a.length; i++) {
      output -= this.a[i] * this.yHistory[i - 1];
    }

    if (this.a[0] !== 1) {
      output /= this.a[0];
    }

    for (let i = this.yHistory.length - 1; i > 0; i--) {
      this.yHistory[i] = this.yHistory[i - 1];
    }

    this.yHistory[0] = output;

    return output;
  }

  processBlock(input, output) {
    for (let i = 0; i < input.length; i++) {
      output[i] = this.process(input[i]);
    }
  }

  reset() {
    this.xHistory.fill(0);
    this.yHistory.fill(0);
  }
}

/**
 * @typedef {Object} IQData
 * @property {Float32Array} I
 * @property {Float32Array} Q
 */

export class Decimator {
  constructor(inputRate, factor, filterLength = 63) {
    this.inputRate = inputRate;
    this.factor = factor;
    this.counter = 0;
    this.outI = new Float32Array(0);
    this.outQ = new Float32Array(0);

    const taps = antiAliasTapCount(factor, filterLength);
    const cutoff = 0.45 * (inputRate / factor);
    this.iFilter = FIRFilter.lowPass(inputRate, cutoff, taps);
    this.qFilter = FIRFilter.lowPass(inputRate, cutoff, taps);
  }

  process(I, Q) {
    if (this.factor <= 1) {
      return { I, Q };
    }

    const outLen = Math.ceil(I.length / this.factor) + 1;

    if (this.outI.length < outLen) {
      this.outI = new Float32Array(outLen);
      this.outQ = new Float32Array(outLen);
    }

    const outI = this.outI;
    const outQ = this.outQ;
    const factor = this.factor;
    let outIdx = 0;

    // Keep every input sample in the delay lines, but only evaluate the
    // kernel at the kept output instants -- factor-of-N cheaper than the
    // previous evaluate-then-discard approach.
    for (let i = 0; i < I.length; i++) {
      this.iFilter.push(I[i]);
      this.qFilter.push(Q[i]);
      this.counter++;

      if (this.counter >= factor) {
        this.counter = 0;
        outI[outIdx] = this.iFilter.compute();
        outQ[outIdx] = this.qFilter.compute();
        outIdx++;
      }
    }

    return { I: outI.subarray(0, outIdx), Q: outQ.subarray(0, outIdx) };
  }

  setFactor(inputRate, factor, filterLength = 63) {
    this.inputRate = inputRate;
    this.factor = factor;

    if (factor > 1) {
      const taps = antiAliasTapCount(factor, filterLength);
      const cutoff = 0.45 * (inputRate / factor);
      this.iFilter = FIRFilter.lowPass(inputRate, cutoff, taps);
      this.qFilter = FIRFilter.lowPass(inputRate, cutoff, taps);
    }

    this.counter = 0;
  }

  getFactor() {
    return this.factor;
  }

  getEffectiveSampleRate() {
    return this.inputRate / this.factor;
  }

  reset() {
    this.iFilter.reset();
    this.qFilter.reset();
    this.counter = 0;
  }
}
