// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

import { DCBlocker, AGC, Downsampler } from '../dsp/filters.js';
import { BaudotDecoder } from '../decode/baudot-decoder.js';

/**
 * @typedef {Object} RTTYDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {number|undefined} audioSampleRate
 * @property {number|undefined} shift
 * @property {number|undefined} baudRate
 * @property {boolean|undefined} reversed
 * @property {number|undefined} markFrequency
 * @property {number|undefined} stopBits
 */

export class RTTYDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.shift = options.shift ?? 170;
    this.baudRate = options.baudRate ?? 45.45;
    this.reversed = options.reversed ?? false;
    // User-configured mark tone; markFrequency/spaceFrequency are derived from
    // it (and swapped when reversed) so repeated setter calls stay idempotent.
    this.baseMarkFrequency = options.markFrequency ?? 2125;
    this.markFrequency = 0;
    this.spaceFrequency = 0;
    this.stopBits = options.stopBits ?? 1.5;
    this.squelchLevel = options.squelchLevel ?? 0;

    // Per-tone complex heterodyne detectors: mixing each tone to DC and
    // low-passing both components at ~the baud rate gives real mark/space
    // selectivity, which audio-frequency real FIR bandpasses cannot achieve for
    // a 170 Hz shift at ~48 kHz (their transition band is ~1.2 kHz wide).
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

    this.baudotDecoder = null;

    this.markEnergy = 0;
    this.spaceEnergy = 0;
    this.energyAlpha = 0.05;

    this.lastBit = 0;
    this.hysteresis = 0.1;

    // Fractional samples per bit; the bit clock carries the remainder
    // instead of truncating ~0.9 samples of drift into every bit.
    this.samplesPerBit = 0;
    this.bitAccumulator = 0;
    this.bitSampleCount = 0;

    this.characterBuffer = 0;
    this.characterBitCount = 0;
    this.waitingForStart = true;
    this.stopBitCount = 0;

    this.outputBuffer = null;

    this.signalLevel = 0;
    this.squelchOpen = true;
    this.squelchAttack = 0.3;
    this.squelchRelease = 0.1;
    this.snapLevelPending = false;

    this.decodedText = '';
    this.maxTextLength = 4096;

    this.samplesPerBit = this.sampleRate / this.baudRate;

    this.updateFrequencies();

    this.dcBlocker = new DCBlocker(this.sampleRate);
    this.agc = new AGC({
      targetLevel: 0.5,
      attackRate: 0.01,
      decayRate: 0.0001,
      maxGain: 50,
    });

    this.baudotDecoder = new BaudotDecoder();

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

      // Mark detector: heterodyne the mark tone to DC, low-pass I/Q at
      // ~the baud rate, take the complex envelope.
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

      // Lock the bit-clock grid to each character's start-bit falling
      // edge; a free-running grid loses characters at unlucky phases.
      if (this.waitingForStart && this.lastBit === 1 && bit === 0) {
        this.bitAccumulator = 0;
        this.bitSampleCount = 0;
      }

      this.lastBit = bit;
      this.outputBuffer[i] = bit * 2 - 1;

      this.bitAccumulator += bit;
      this.bitSampleCount++;

      if (this.bitSampleCount >= this.samplesPerBit) {
        const averageBit = this.bitAccumulator / this.bitSampleCount > 0.5 ? 1 : 0;
        this.processBit(averageBit);
        this.bitAccumulator = 0;
        // Carry the fractional remainder of the bit period.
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

  processBit(bit) {
    if (this.waitingForStart) {
      if (bit === 0) {
        this.waitingForStart = false;
        this.characterBuffer = 0;
        this.characterBitCount = 0;
        this.stopBitCount = 0;
      }
    } else if (this.characterBitCount < 5) {
      this.characterBuffer = (this.characterBuffer >> 1) | ((bit ? 1 : 0) << 4);
      this.characterBitCount++;
    } else {
      this.stopBitCount++;
      const requiredStops = this.stopBits === 1.5 ? 1 : this.stopBits;

      if (this.stopBitCount >= requiredStops) {
        if (bit === 1) {
          const char = this.baudotDecoder.decode(this.characterBuffer);

          if (char && char !== '\0') {
            this.decodedText += char;

            if (this.decodedText.length > this.maxTextLength) {
              this.decodedText = this.decodedText.slice(-this.maxTextLength / 2);
            }
          }
        }

        this.waitingForStart = true;
      }
    }
  }

  getDecodedText() {
    return this.decodedText;
  }

  clearText() {
    this.decodedText = '';
    this.baudotDecoder.clearText();
  }

  getMarkEnergy() {
    return this.markEnergy;
  }

  getSpaceEnergy() {
    return this.spaceEnergy;
  }

  isLettersShift() {
    return this.baudotDecoder.isLetters();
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

  setMarkFrequency(frequency) {
    this.baseMarkFrequency = Math.max(300, Math.min(3000, frequency));
    this.updateFrequencies();
  }

  getMarkFrequency() {
    return this.baseMarkFrequency;
  }

  // Derive the tone pair non-destructively from baseMarkFrequency: the old
  // code re-swapped the already-swapped markFrequency on every call when
  // reversed=true, walking the tone plan upward by `shift` each time.
  updateFrequencies() {
    const mark = this.baseMarkFrequency;
    const space = mark + this.shift;
    this.markFrequency = this.reversed ? space : mark;
    this.spaceFrequency = this.reversed ? mark : space;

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
    this.bitAccumulator = 0;
    this.bitSampleCount = 0;
    this.characterBuffer = 0;
    this.characterBitCount = 0;
    this.waitingForStart = true;
    this.stopBitCount = 0;
    this.decodedText = '';
    this.dcBlocker.reset();
    this.agc.reset();
    this.baudotDecoder.reset();

    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}

export class RTTYRDemodulator extends RTTYDemodulator {
  constructor(options) {
    super({
      ...options,
      reversed: true,
    });
  }
}
