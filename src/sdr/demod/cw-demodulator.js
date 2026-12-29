// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

import { FIRFilter, DCBlocker, AGC, Downsampler } from '../dsp/filters.js';

// APP DEVIATION: the Radio filter-shape scales every channel-filter tap
// count (soft 0.5 / normal 1 / sharp 2); kept across re-ports.
function scaledTaps(baseTaps, scale) {
  const taps = Math.max(15, Math.round(baseTaps * (Number.isFinite(scale) && scale > 0 ? scale : 1)));
  return taps % 2 === 0 ? taps + 1 : taps;
}

/**
 * @typedef {Object} CWDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {number|undefined} audioSampleRate
 * @property {number|undefined} bfoFrequency
 */

export class CWDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.bfoFrequency = options.bfoFrequency ?? 700;
    this.bandwidth = options.bandwidth ?? 500;
    this.squelchLevel = options.squelchLevel ?? 0;
    this.filterTapScale = options.filterTapScale ?? 1;

    this.bfoPhase = 0;
    this.bfoPhaseIncrement = (2 * Math.PI * this.bfoFrequency) / this.sampleRate;

    // Built by setupFilters(), which the constructor always calls.
    this.bandpassFilter = null;
    this.dcBlocker = new DCBlocker(this.sampleRate);
    this.agc = new AGC({
      targetLevel: 0.4,
      attackRate: 0.02,
      decayRate: 0.0005,
      maxGain: 200,
    });
    this.downsampler = null;

    this.outputBuffer = null;
    this.mixedBuffer = null;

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

    this.bfoPhaseIncrement = (2 * Math.PI * this.bfoFrequency) / this.sampleRate;

    // The audible beat tone sits at |BFO| regardless of the BFO's sign (the
    // sign only selects the sideband in the mixer), so the audio filter band
    // must be built from the magnitude. 255 taps: 63 taps at ~48 kHz cannot
    // realize a few-hundred-Hz passband (NCW's 200 Hz band was -15 dB at its
    // own center while passing 1.2 kHz).
    const tone = Math.abs(this.bfoFrequency);
    const lowFreq = Math.max(100, tone - this.bandwidth / 2);
    const highFreq = tone + this.bandwidth / 2;
    this.bandpassFilter = FIRFilter.bandPass(this.sampleRate, lowFreq, highFreq, scaledTaps(255, this.filterTapScale));
  }

  demodulate(I, Q) {
    const len = I.length;

    if (!this.outputBuffer || this.outputBuffer.length !== len) {
      this.outputBuffer = new Float32Array(len);
      this.mixedBuffer = new Float32Array(len);
    }

    let sumSquared = 0;

    for (let i = 0; i < len; i++) {
      const bfoCos = Math.cos(this.bfoPhase);
      const bfoSin = Math.sin(this.bfoPhase);

      const mixed = I[i] * bfoCos + Q[i] * bfoSin;
      this.mixedBuffer[i] = mixed;

      sumSquared += I[i] * I[i] + Q[i] * Q[i];

      this.bfoPhase += this.bfoPhaseIncrement;

      if (this.bfoPhase > Math.PI) {
        this.bfoPhase -= 2 * Math.PI;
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

    this.bandpassFilter.processBlock(this.mixedBuffer, this.outputBuffer);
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

  setBFOFrequency(frequency) {
    // Clamp the magnitude but keep the sign: CWR/NCWR use a negative BFO
    // for the reverse sideband.
    const sign = frequency < 0 ? -1 : 1;
    this.bfoFrequency = sign * Math.max(200, Math.min(2000, Math.abs(frequency)));
    this.setupFilters();
  }

  getBFOFrequency() {
    return this.bfoFrequency;
  }

  setBandwidth(bandwidth) {
    this.bandwidth = Math.max(50, Math.min(2000, bandwidth));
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
    this.bfoPhase = 0;
    this.bandpassFilter.reset();
    this.dcBlocker.reset();
    this.agc.reset();

    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}

export class CWRDemodulator extends CWDemodulator {
  constructor(options) {
    super({
      ...options,
      bfoFrequency: -(options.bfoFrequency ?? 700),
      bandwidth: options.bandwidth ?? 500,
    });
  }
}

export class NCWDemodulator extends CWDemodulator {
  constructor(options) {
    super({
      ...options,
      bfoFrequency: options.bfoFrequency ?? 700,
      bandwidth: 200,
    });
  }
}

export class NCWRDemodulator extends CWDemodulator {
  constructor(options) {
    super({
      ...options,
      bfoFrequency: -(options.bfoFrequency ?? 700),
      bandwidth: 200,
    });
  }
}
