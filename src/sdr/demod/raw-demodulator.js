// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

import { Downsampler } from '../dsp/filters.js';

/**
 * @typedef {Object} RAWDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {number|undefined} audioSampleRate
 * @property {string|undefined} mode 'i' | 'q' | 'magnitude' | 'phase'
 */

export class RAWDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.squelchLevel = options.squelchLevel ?? 0;
    this.mode = options.mode ?? 'magnitude';

    this.downsampler = null;
    this.outputBuffer = null;

    this.signalLevel = 0;
    this.squelchOpen = true;
    this.squelchAttack = 0.3;
    this.squelchRelease = 0.1;
    this.snapLevelPending = false;

    this.setupFilters();
  }

  setupFilters() {
    const rateRatio = this.sampleRate / this.audioSampleRate;

    if (Math.abs(rateRatio - 1) > 0.001) {
      this.downsampler = new Downsampler(this.sampleRate, this.audioSampleRate, 31);
    } else {
      this.downsampler = null;
    }
  }

  demodulate(I, Q) {
    const len = I.length;

    if (!this.outputBuffer || this.outputBuffer.length !== len) {
      this.outputBuffer = new Float32Array(len);
    }

    let sumSquared = 0;

    switch (this.mode) {
      case 'i':
        for (let i = 0; i < len; i++) {
          this.outputBuffer[i] = I[i];
          sumSquared += I[i] * I[i] + Q[i] * Q[i];
        }
        break;

      case 'q':
        for (let i = 0; i < len; i++) {
          this.outputBuffer[i] = Q[i];
          sumSquared += I[i] * I[i] + Q[i] * Q[i];
        }
        break;

      case 'phase':
        for (let i = 0; i < len; i++) {
          this.outputBuffer[i] = Math.atan2(Q[i], I[i]) / Math.PI;
          sumSquared += I[i] * I[i] + Q[i] * Q[i];
        }
        break;

      case 'magnitude':
      default:
        for (let i = 0; i < len; i++) {
          this.outputBuffer[i] = Math.sqrt(I[i] * I[i] + Q[i] * Q[i]);
          sumSquared += I[i] * I[i] + Q[i] * Q[i];
        }
        break;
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

    let result = this.outputBuffer;

    if (this.downsampler) {
      result = this.downsampler.process(this.outputBuffer);
    }

    if (!this.squelchOpen) {
      result.fill(0);
    }

    return result;
  }

  setMode(mode) {
    this.mode = mode;
  }

  getMode() {
    return this.mode;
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
    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}
