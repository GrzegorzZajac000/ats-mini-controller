// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

import { DCBlocker, AGC, Downsampler, FIRFilter } from '../dsp/filters.js';

// APP DEVIATION: the Radio filter-shape scales every channel-filter tap
// count (soft 0.5 / normal 1 / sharp 2); kept across re-ports.
function scaledTaps(baseTaps, scale) {
  const taps = Math.max(15, Math.round(baseTaps * (Number.isFinite(scale) && scale > 0 ? scale : 1)));
  return taps % 2 === 0 ? taps + 1 : taps;
}

/**
 * @typedef {Object} DSBDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {number|undefined} audioSampleRate
 */

export class DSBDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.squelchLevel = options.squelchLevel ?? 0;
    this.filterTapScale = options.filterTapScale ?? 1;

    this.phase = 0;
    this.frequency = 0;
    // Costas-loop gains for the normalized phase detector at ~48 kHz operation.
    this.phaseAlpha = 0.002;
    this.freqAlpha = 2e-6;
    // Frequency-integrator clamp (rad/sample), set from the sample rate.
    this.maxFrequency = 0;

    const armBandwidth = 5000;
    this.iLpf = FIRFilter.lowPass(this.sampleRate, armBandwidth, scaledTaps(63, this.filterTapScale));
    this.qLpf = FIRFilter.lowPass(this.sampleRate, armBandwidth, scaledTaps(63, this.filterTapScale));

    this.dcBlocker = new DCBlocker(this.sampleRate);
    this.agc = new AGC({
      targetLevel: 0.5,
      attackRate: 0.01,
      decayRate: 0.0001,
    });
    this.downsampler = null;

    this.outputBuffer = null;

    this.signalLevel = 0;
    this.squelchOpen = true;
    this.squelchAttack = 0.3;
    this.squelchRelease = 0.1;
    this.snapLevelPending = false;

    this.setupFilters();
  }

  getIdealInputRate() {
    return this.audioSampleRate;
  }

  setupFilters() {
    const rateRatio = this.sampleRate / this.audioSampleRate;

    this.dcBlocker.setSampleRate(this.sampleRate);
    this.agc.setSampleRate(this.sampleRate);

    // Cap the tracked carrier offset at ±300 Hz.
    this.maxFrequency = (2 * Math.PI * 300) / this.sampleRate;

    if (Math.abs(rateRatio - 1) > 0.001) {
      this.downsampler = new Downsampler(this.sampleRate, this.audioSampleRate);
    } else {
      this.downsampler = null;
    }

    const armBandwidth = 5000;
    this.iLpf = FIRFilter.lowPass(this.sampleRate, armBandwidth, scaledTaps(63, this.filterTapScale));
    this.qLpf = FIRFilter.lowPass(this.sampleRate, armBandwidth, scaledTaps(63, this.filterTapScale));
  }

  /** APP DEVIATION: channel-filter shape as a tap-count multiplier. */
  setFilterShape(scale) {
    this.filterTapScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    this.setupFilters();
  }

  demodulate(I, Q) {
    const len = I.length;

    if (!this.outputBuffer || this.outputBuffer.length !== len) {
      this.outputBuffer = new Float32Array(len);
    }

    let sumSquared = 0;

    for (let i = 0; i < len; i++) {
      const cos = Math.cos(this.phase);
      const sin = Math.sin(this.phase);

      sumSquared += I[i] * I[i] + Q[i] * Q[i];

      const mixedI = I[i] * cos + Q[i] * sin;
      const mixedQ = Q[i] * cos - I[i] * sin;

      const filtI = this.iLpf.process(mixedI);
      const filtQ = this.qLpf.process(mixedQ);

      // Normalize the Costas detector by the arm power so loop dynamics do
      // not depend on the input amplitude (the raw I*Q product was unstable
      // at full scale and could not acquire at low signal levels).
      const armPower = filtI * filtI + filtQ * filtQ;
      const phaseError = armPower > 1e-9 ? (filtI * filtQ) / armPower : 0;

      this.frequency += this.freqAlpha * phaseError;

      if (this.frequency > this.maxFrequency) {
        this.frequency = this.maxFrequency;
      } else if (this.frequency < -this.maxFrequency) {
        this.frequency = -this.maxFrequency;
      }

      this.phase += this.frequency + this.phaseAlpha * phaseError;

      if (this.phase > Math.PI) {
        this.phase -= 2 * Math.PI;
      } else if (this.phase < -Math.PI) {
        this.phase += 2 * Math.PI;
      }

      this.outputBuffer[i] = filtI;
    }

    const rms = Math.sqrt(sumSquared / len);
    const newSignalLevel = 20 * Math.log10(Math.max(rms, 1e-10));

    if (this.snapLevelPending) {
      this.snapLevelPending = false;
      this.signalLevel = newSignalLevel;
    } else {
      const alpha = newSignalLevel > this.signalLevel ? this.squelchAttack : this.squelchRelease;
      this.signalLevel = this.signalLevel + alpha * (newSignalLevel - this.signalLevel);
    }

    if (this.squelchLevel > 0) {
      const threshold = -80 + (this.squelchLevel / 100) * 80;
      this.squelchOpen = this.signalLevel > threshold;
    } else {
      this.squelchOpen = true;
    }

    this.dcBlocker.processBlock(this.outputBuffer, this.outputBuffer);
    this.agc.processBlock(this.outputBuffer, this.outputBuffer);

    let result = this.outputBuffer;

    if (this.downsampler) {
      result = this.downsampler.process(this.outputBuffer);
    }

    if (!this.squelchOpen) {
      result.fill(0);
    }

    return result;
  }

  setSampleRate(sampleRate) {
    this.sampleRate = sampleRate;
    this.setupFilters();
  }

  getSampleRate() {
    return this.sampleRate;
  }

  setSquelchLevel(level) {
    this.squelchLevel = Math.max(0, Math.min(100, level));
  }

  getSquelchLevel() {
    return this.squelchLevel;
  }

  isSquelchOpen() {
    return this.squelchOpen;
  }

  getSignalLevel() {
    return this.signalLevel;
  }

  snapSignalLevel() {
    this.snapLevelPending = true;
  }

  reset() {
    this.phase = 0;
    this.frequency = 0;
    this.iLpf.reset();
    this.qLpf.reset();
    this.dcBlocker.reset();
    this.agc.reset();

    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}
