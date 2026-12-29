// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

import { DCBlocker, AGC, Downsampler } from '../dsp/filters.js';

/**
 * @typedef {Object} FSKDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {number|undefined} audioSampleRate
 * @property {number|undefined} shift
 * @property {number|undefined} baudRate
 * @property {boolean|undefined} reversed
 * @property {number|undefined} centerFrequency
 */

export class FSKDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.shift = options.shift ?? 170;
    this.baudRate = options.baudRate ?? 45.45;
    this.reversed = options.reversed ?? false;
    this.centerFrequency = options.centerFrequency ?? 1000;
    this.squelchLevel = options.squelchLevel ?? 0;

    this.markFrequency = 0;
    this.spaceFrequency = 0;

    // Per-tone complex heterodyne detectors (see rtty-demodulator.js): real
    // FIR bandpasses at ~48 kHz cannot separate tones a few hundred Hz apart.
    this.markPhase = 0;
    this.markPhaseInc = 0;
    this.spacePhase = 0;
    this.spacePhaseInc = 0;
    this.markILP = 0;
    this.markQLP = 0;
    this.spaceILP = 0;
    this.spaceQLP = 0;
    this.toneLPAlpha = 0;

    this.dcBlocker = null;
    this.agc = null;
    this.downsampler = null;

    this.markEnergy = 0;
    this.spaceEnergy = 0;
    this.energyAlpha = 0.1;

    this.lastBit = 0;
    this.hysteresis = 0.1;

    // Baud-rate bit clock: bits are majority-voted over one bit period instead
    // of pushing a raw per-sample slicer decision for every input sample.
    this.samplesPerBit = 0;
    this.bitAccumulator = 0;
    this.bitSampleCount = 0;
    this.droppedBits = 0;

    this.outputBuffer = null;

    this.signalLevel = 0;
    this.squelchOpen = true;
    this.squelchAttack = 0.3;
    this.squelchRelease = 0.1;
    this.snapLevelPending = false;

    this.bitBuffer = [];
    this.maxBitBufferSize = 1024;

    this.samplesPerBit = this.sampleRate / this.baudRate;
    this.updateFrequencies();

    this.dcBlocker = new DCBlocker(this.sampleRate);
    this.agc = new AGC({
      targetLevel: 0.5,
      attackRate: 0.01,
      decayRate: 0.0001,
      maxGain: 50,
    });

    this.setupFilters();
  }

  // The mark/space bandpass filters sit at audio tone frequencies and have no
  // selectivity at MS/s rates; Radio decimates the IQ near the audio rate first.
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
  }

  demodulate(I, Q) {
    const len = I.length;

    if (!this.outputBuffer || this.outputBuffer.length !== len) {
      this.outputBuffer = new Float32Array(len);
    }

    let sumSquared = 0;
    const lpAlpha = this.toneLPAlpha;

    for (let i = 0; i < len; i++) {
      sumSquared += I[i] * I[i] + Q[i] * Q[i];

      // Mark detector: heterodyne to DC, low-pass I/Q at ~the baud rate,
      // take the complex envelope.
      const mc = Math.cos(this.markPhase);
      const ms = Math.sin(this.markPhase);
      this.markPhase += this.markPhaseInc;

      if (this.markPhase > 2 * Math.PI) {
        this.markPhase -= 2 * Math.PI;
      }

      this.markILP += lpAlpha * ((I[i] * mc + Q[i] * ms) - this.markILP);
      this.markQLP += lpAlpha * ((Q[i] * mc - I[i] * ms) - this.markQLP);
      const markPower = this.markILP * this.markILP + this.markQLP * this.markQLP;

      // Space detector, identically.
      const sc = Math.cos(this.spacePhase);
      const ss = Math.sin(this.spacePhase);
      this.spacePhase += this.spacePhaseInc;

      if (this.spacePhase > 2 * Math.PI) {
        this.spacePhase -= 2 * Math.PI;
      }

      this.spaceILP += lpAlpha * ((I[i] * sc + Q[i] * ss) - this.spaceILP);
      this.spaceQLP += lpAlpha * ((Q[i] * sc - I[i] * ss) - this.spaceQLP);
      const spacePower = this.spaceILP * this.spaceILP + this.spaceQLP * this.spaceQLP;

      this.markEnergy = this.markEnergy * (1 - this.energyAlpha) + markPower * this.energyAlpha;
      this.spaceEnergy = this.spaceEnergy * (1 - this.energyAlpha) + spacePower * this.energyAlpha;

      const diff = this.markEnergy - this.spaceEnergy;
      const total = this.markEnergy + this.spaceEnergy + 1e-10;
      const normalized = diff / total;

      let bit;

      if (this.lastBit === 1) {
        bit = normalized > -this.hysteresis ? 1 : 0;
      } else {
        bit = normalized > this.hysteresis ? 1 : 0;
      }

      this.lastBit = bit;
      this.outputBuffer[i] = bit * 2 - 1;

      // Majority-vote one decision per bit period; the raw per-sample
      // slicer stream was ~1000x the baud rate and overflowed instantly.
      this.bitAccumulator += bit;
      this.bitSampleCount++;

      if (this.bitSampleCount >= this.samplesPerBit) {
        const decided = this.bitAccumulator / this.bitSampleCount > 0.5 ? 1 : 0;

        if (this.bitBuffer.length >= this.maxBitBufferSize) {
          // Drop the oldest bit, observably.
          this.bitBuffer.shift();
          this.droppedBits++;
        }

        this.bitBuffer.push(decided);
        this.bitAccumulator = 0;
        this.bitSampleCount -= this.samplesPerBit;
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

  getBitStream() {
    const bits = [...this.bitBuffer];
    this.bitBuffer = [];
    return bits;
  }

  getDroppedBits() {
    return this.droppedBits;
  }

  getMarkEnergy() {
    return this.markEnergy;
  }

  getSpaceEnergy() {
    return this.spaceEnergy;
  }

  setShift(shift) {
    this.shift = Math.max(50, Math.min(1000, shift));
    this.updateFrequencies();
  }

  getShift() {
    return this.shift;
  }

  setBaudRate(baudRate) {
    this.baudRate = Math.max(10, Math.min(300, baudRate));
    this.samplesPerBit = this.sampleRate / this.baudRate;
    // The tone low-pass corner follows the baud rate.
    this.updateFrequencies();
  }

  getBaudRate() {
    return this.baudRate;
  }

  setReversed(reversed) {
    this.reversed = reversed;
    this.updateFrequencies();
  }

  isReversed() {
    return this.reversed;
  }

  setCenterFrequency(frequency) {
    this.centerFrequency = Math.max(300, Math.min(3000, frequency));
    this.updateFrequencies();
  }

  getCenterFrequency() {
    return this.centerFrequency;
  }

  updateFrequencies() {
    this.markFrequency = this.centerFrequency + this.shift / 2;
    this.spaceFrequency = this.centerFrequency - this.shift / 2;

    if (this.reversed) {
      const temp = this.markFrequency;
      this.markFrequency = this.spaceFrequency;
      this.spaceFrequency = temp;
    }

    this.markPhaseInc = (2 * Math.PI * this.markFrequency) / this.sampleRate;
    this.spacePhaseInc = (2 * Math.PI * this.spaceFrequency) / this.sampleRate;
    this.toneLPAlpha = 1 - Math.exp((-2 * Math.PI * 0.75 * this.baudRate) / this.sampleRate);
  }

  setSampleRate(sampleRate) {
    this.sampleRate = sampleRate;
    this.samplesPerBit = this.sampleRate / this.baudRate;
    this.updateFrequencies();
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
    this.markPhase = 0;
    this.spacePhase = 0;
    this.markILP = 0;
    this.markQLP = 0;
    this.spaceILP = 0;
    this.spaceQLP = 0;
    this.markEnergy = 0;
    this.spaceEnergy = 0;
    this.lastBit = 0;
    this.bitBuffer = [];
    this.bitAccumulator = 0;
    this.bitSampleCount = 0;
    this.droppedBits = 0;
    this.dcBlocker.reset();
    this.agc.reset();

    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}

export class FSKRDemodulator extends FSKDemodulator {
  constructor(options) {
    super({
      ...options,
      reversed: true,
    });
  }
}
