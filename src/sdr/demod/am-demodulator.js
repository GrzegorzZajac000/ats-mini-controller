// Copyright 2013 Google Inc., 2024 Jacobo Tarrio Barreiro.
// Licensed under the Apache License, Version 2.0 (the "License"); you may not
// use this file except in compliance with the License. A copy is in
// public/third-party-licenses.txt and at http://www.apache.org/licenses/LICENSE-2.0
// Distributed on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND.
//
// Modified by Grzegorz Zając for ATS Mini Controller (2026): ported to plain
// JS through webusb_rtlsdr, the author's unpublished prototype.
// AMDemodulator's carrier tracker (a one-pole average of the envelope with
// alpha = 1 - exp(-1 / (rate * time constant)), output = envelope / carrier
// - 1) derives from jtarrio/signals' AMDemodulator. The channel filter, AGC
// and squelch around it, AMSyncDemodulator and NAMDemodulator are app code
// first written in the prototype. TypeScript types became JSDoc.

import { DCBlocker, AGC, Downsampler, FIRFilter } from '../dsp/filters.js';

// APP DEVIATION: the Radio filter-shape scales every channel-filter tap
// count (soft 0.5 / normal 1 / sharp 2); kept across re-ports.
function scaledTaps(baseTaps, scale) {
  const taps = Math.max(15, Math.round(baseTaps * (Number.isFinite(scale) && scale > 0 ? scale : 1)));
  return taps % 2 === 0 ? taps + 1 : taps;
}

/**
 * @typedef {Object} AMDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {number|undefined} audioSampleRate
 * @property {boolean|undefined} agcEnabled
 */

export class AMDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.bandwidth = options.bandwidth ?? 5000;
    this.squelchLevel = options.squelchLevel ?? 0;
    this.filterTapScale = options.filterTapScale ?? 1;

    this.dcBlocker = new DCBlocker(this.sampleRate);
    // Post-detection audio low-pass; without it, an adjacent 9/10 kHz-spaced MW
    // carrier beats against the envelope as an unfiltered heterodyne whistle.
    this.audioFilter = null;

    this.carrierAmplitude = 0;
    // The carrier-amplitude estimate is a one-pole LPF whose corner must stay
    // well below the audio band; derive its coefficient from a fixed time
    // constant so it does not turn into a kHz-order high-pass at MS/s rates.
    this.carrierTimeConstant = 0.02;
    this.carrierAlpha = 0.01;

    this.downsampler = null;
    this.outputBuffer = null;

    this.signalLevel = 0;
    this.squelchOpen = true;
    this.squelchAttack = 0.3;
    this.squelchRelease = 0.1;
    this.snapLevelPending = false;

    if (options.agcEnabled !== false) {
      this.agc = new AGC({
        targetLevel: 0.5,
        attackRate: 0.01,
        decayRate: 0.0001,
        maxGain: 50,
        minGain: 0.1,
      });
    } else {
      this.agc = null;
    }

    this.setupFilters();
  }

  // AM envelope detection runs at the demodulator input rate; keep it near the
  // audio rate so the carrier tracker, DC blocker and AGC stay in their design
  // regime.
  getIdealInputRate() {
    return this.audioSampleRate;
  }

  setupFilters() {
    const rateRatio = this.sampleRate / this.audioSampleRate;

    this.carrierAlpha = 1 - Math.exp(-1 / (this.sampleRate * this.carrierTimeConstant));
    this.dcBlocker.setSampleRate(this.sampleRate);

    if (this.agc) {
      this.agc.setSampleRate(this.sampleRate);
    }

    if (Math.abs(rateRatio - 1) > 0.001) {
      this.downsampler = new Downsampler(this.sampleRate, this.audioSampleRate);
    } else {
      this.downsampler = null;
    }

    this.audioFilter = FIRFilter.lowPass(
      this.sampleRate,
      Math.min(this.bandwidth, 0.45 * this.sampleRate),
      scaledTaps(63, this.filterTapScale),
    );
  }

  demodulate(I, Q) {
    const len = I.length;

    if (!this.outputBuffer || this.outputBuffer.length !== len) {
      this.outputBuffer = new Float32Array(len);
    }

    let sumSquared = 0;

    for (let i = 0; i < len; i++) {
      const amplitude = Math.sqrt(I[i] * I[i] + Q[i] * Q[i]);

      sumSquared += I[i] * I[i] + Q[i] * Q[i];

      this.carrierAmplitude += this.carrierAlpha * (amplitude - this.carrierAmplitude);

      if (this.carrierAmplitude > 0.001) {
        this.outputBuffer[i] = (amplitude / this.carrierAmplitude) - 1;
      } else {
        this.outputBuffer[i] = 0;
      }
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

    this.audioFilter.processBlock(this.outputBuffer, this.outputBuffer);
    this.dcBlocker.processBlock(this.outputBuffer, this.outputBuffer);

    if (this.agc) {
      this.agc.processBlock(this.outputBuffer, this.outputBuffer);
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

  setSampleRate(sampleRate) {
    this.sampleRate = sampleRate;
    this.setupFilters();
  }

  getSampleRate() {
    return this.sampleRate;
  }

  setBandwidth(bandwidth) {
    this.bandwidth = Math.max(1000, Math.min(10000, bandwidth));
    this.setupFilters();
  }

  /** APP DEVIATION: channel-filter shape as a tap-count multiplier. */
  setFilterShape(scale) {
    this.filterTapScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    this.setBandwidth(this.bandwidth);
  }

  getBandwidth() {
    return this.bandwidth;
  }

  setAGCEnabled(enabled) {
    if (enabled && !this.agc) {
      this.agc = new AGC({
        targetLevel: 0.5,
        attackRate: 0.01,
        decayRate: 0.0001,
        maxGain: 50,
        minGain: 0.1,
      });
      this.agc.setSampleRate(this.sampleRate);
    } else if (!enabled) {
      this.agc = null;
    }
  }

  isAGCEnabled() {
    return this.agc !== null;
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
    this.carrierAmplitude = 0;
    this.audioFilter.reset();
    this.dcBlocker.reset();

    if (this.agc) {
      this.agc.reset();
    }

    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}

export class AMSyncDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.bandwidth = options.bandwidth ?? 5000;
    this.squelchLevel = options.squelchLevel ?? 0;
    this.filterTapScale = options.filterTapScale ?? 1;

    this.phase = 0;
    this.frequency = 0;
    this.phaseAlpha = 0.01;
    this.freqAlpha = 0.001;

    this.dcBlocker = new DCBlocker(this.sampleRate);
    this.agc = new AGC({
      targetLevel: 0.5,
      attackRate: 0.01,
      decayRate: 0.0001,
    });
    this.downsampler = null;
    this.audioFilter = null;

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

    if (Math.abs(rateRatio - 1) > 0.001) {
      this.downsampler = new Downsampler(this.sampleRate, this.audioSampleRate);
    } else {
      this.downsampler = null;
    }

    this.audioFilter = FIRFilter.lowPass(
      this.sampleRate,
      Math.min(this.bandwidth, 0.45 * this.sampleRate),
      scaledTaps(63, this.filterTapScale),
    );
  }

  setBandwidth(bandwidth) {
    this.bandwidth = Math.max(1000, Math.min(10000, bandwidth));
    this.setupFilters();
  }

  /** APP DEVIATION: channel-filter shape as a tap-count multiplier. */
  setFilterShape(scale) {
    this.filterTapScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
    this.setBandwidth(this.bandwidth);
  }

  getBandwidth() {
    return this.bandwidth;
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

      const phaseError = mixedQ * Math.sign(mixedI);

      this.frequency += this.freqAlpha * phaseError;
      this.phase += this.frequency + this.phaseAlpha * phaseError;

      if (this.phase > Math.PI) {
        this.phase -= 2 * Math.PI;
      } else if (this.phase < -Math.PI) {
        this.phase += 2 * Math.PI;
      }

      this.outputBuffer[i] = mixedI;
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

    this.audioFilter.processBlock(this.outputBuffer, this.outputBuffer);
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
    this.audioFilter.reset();
    this.dcBlocker.reset();
    this.agc.reset();

    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}

export class NAMDemodulator extends AMDemodulator {
  constructor(options) {
    super({
      ...options,
      agcEnabled: true,
    });
  }
}
