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
 * @typedef {Object} SSBDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {string|undefined} mode 'usb' | 'lsb'
 * @property {number|undefined} audioSampleRate
 */

export class SSBDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.mode = options.mode ?? 'usb';
    this.bandwidth = options.bandwidth ?? 3000;
    this.squelchLevel = options.squelchLevel ?? 0;
    this.filterTapScale = options.filterTapScale ?? 1;

    this.hilbertFilter = this.createHilbertFilter(63);
    // A 63-tap Hilbert transformer has a group delay of 31 samples. A 32-slot
    // ring read as "oldest" (write at p, read (p+1)%32) yields exactly x[n-31];
    // a 31-slot ring gave x[n-30] and left a residual phase error.
    this.delayBuffer = new Float32Array(Math.floor(63 / 2) + 1);
    this.delayIndex = 0;

    this.audioFilter = FIRFilter.lowPass(this.sampleRate, this.bandwidth, scaledTaps(63, this.filterTapScale));
    this.dcBlocker = new DCBlocker(this.sampleRate);
    this.agc = new AGC({
      targetLevel: 0.4,
      attackRate: 0.01,
      decayRate: 0.0001,
      maxGain: 100,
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

  // The 63-tap Hilbert transformer only approximates |H|=1 for f well above
  // 2*Fs/N, so it must run near the audio rate; Radio decimates the IQ to this
  // rate before demodulation.
  getIdealInputRate() {
    return this.audioSampleRate;
  }

  createHilbertFilter(length) {
    const coefficients = new Float32Array(length);
    const center = Math.floor(length / 2);

    for (let i = 0; i < length; i++) {
      if (i === center) {
        coefficients[i] = 0;
      } else {
        const n = i - center;

        if (n % 2 !== 0) {
          coefficients[i] = 2 / (Math.PI * n);
        } else {
          coefficients[i] = 0;
        }

        const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (length - 1));
        coefficients[i] *= window;
      }
    }

    return new FIRFilter(coefficients);
  }

  setupFilters() {
    const rateRatio = this.sampleRate / this.audioSampleRate;

    this.dcBlocker.setSampleRate(this.sampleRate);
    this.agc.setSampleRate(this.sampleRate);
    this.linearDownsampler = null;

    if (Math.abs(rateRatio - 1) > 0.001) {
      this.downsampler = new Downsampler(this.sampleRate, this.audioSampleRate);
    } else {
      this.downsampler = null;
    }

    // Keep the tap count consistent with the constructor / setBandwidth (63);
    // setupFilters previously halved it to 31 on every mode/rate change.
    this.audioFilter = FIRFilter.lowPass(this.sampleRate, this.bandwidth, scaledTaps(63, this.filterTapScale));
  }

  demodulate(I, Q) {
    const len = I.length;

    if (!this.outputBuffer || this.outputBuffer.length !== len) {
      this.outputBuffer = new Float32Array(len);
    }

    let sumSquared = 0;

    // Phasing method at the carrier point (the radio tunes the suppressed
    // carrier to DC): with the Hilbert convention H{Q} = -j*sgn(f)*Q,
    // I - H{Q} keeps POSITIVE baseband frequencies (upper sideband) and
    // I + H{Q} keeps negative ones (lower sideband). The previous code had
    // the signs swapped and pre-shifted by ±1.5 kHz, which rejected the
    // wanted sideband and spectrally inverted the rest.
    for (let i = 0; i < len; i++) {
      const hilbertQ = this.hilbertFilter.process(Q[i]);

      this.delayBuffer[this.delayIndex] = I[i];
      const delayLen = this.delayBuffer.length;
      const delayedI = this.delayBuffer[(this.delayIndex + 1) % delayLen];
      this.delayIndex = (this.delayIndex + 1) % delayLen;

      sumSquared += I[i] * I[i] + Q[i] * Q[i];

      if (this.mode === 'usb') {
        this.outputBuffer[i] = delayedI - hilbertQ;
      } else {
        this.outputBuffer[i] = delayedI + hilbertQ;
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
    // The clean tap (decoders that want the audio before AGC), at the output
    // rate like `result` below; only while wanted.
    if (!this.keepLinear) {
      this.linearOutput = null;
    } else if (this.downsampler) {
      this.linearDownsampler ??= new Downsampler(this.sampleRate, this.audioSampleRate);
      this.linearOutput = this.linearDownsampler.process(this.outputBuffer);
    } else {
      if (!this.linearBuf || this.linearBuf.length !== this.outputBuffer.length) this.linearBuf = new Float32Array(this.outputBuffer.length);
      this.linearBuf.set(this.outputBuffer);
      this.linearOutput = this.linearBuf;
    }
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

  setMode(mode) {
    this.mode = mode;
    this.setupFilters();
  }

  getMode() {
    return this.mode;
  }

  setBandwidth(bandwidth) {
    this.bandwidth = Math.max(100, Math.min(5000, bandwidth));
    this.audioFilter = FIRFilter.lowPass(this.sampleRate, this.bandwidth, scaledTaps(63, this.filterTapScale));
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
    this.hilbertFilter.reset();
    this.audioFilter.reset();
    this.dcBlocker.reset();
    this.agc.reset();
    this.delayBuffer.fill(0);
    this.delayIndex = 0;

    this.linearDownsampler?.reset();
    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}

export class USBDemodulator extends SSBDemodulator {
  constructor(options) {
    super({ ...options, mode: 'usb' });
  }
}

export class LSBDemodulator extends SSBDemodulator {
  constructor(options) {
    super({ ...options, mode: 'lsb' });
  }
}

export class DIGDemodulator extends SSBDemodulator {
  constructor(options) {
    super({
      ...options,
      mode: 'usb',
      bandwidth: 4000,
    });
  }
}
