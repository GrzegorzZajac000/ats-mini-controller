// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc. One deliberate deviation from
// the prototype: the constructor/setup/setSampleRate no longer
// console.group/log (this app's e2e consoleGuard fails on unexpected console
// output; engine modules stay silent).

import { FIRFilter, Downsampler, DCBlocker, Deemphasis, AGC } from '../dsp/filters.js';

/**
 * @typedef {Object} FMDemodulatorOptions
 * @property {number} sampleRate
 * @property {number|undefined} squelchLevel
 * @property {number|undefined} bandwidth
 * @property {number|undefined} maxDeviation
 * @property {number|undefined} audioSampleRate
 * @property {boolean|undefined} stereo
 * @property {number|undefined} deemphasisTimeConstant
 */

export class FMDemodulator {
  constructor(options) {
    this.sampleRate = options.sampleRate;
    this.maxDeviation = options.maxDeviation ?? 75000;
    this.audioSampleRate = options.audioSampleRate ?? 48000;
    this.deemphasisTimeConstant = options.deemphasisTimeConstant ?? 75e-6;
    this.squelchLevel = options.squelchLevel ?? 0;
    // APP DEVIATION (Radio section): the channel-filter shape (a tap-count
    // multiplier, 0.5/1/2), a de-emphasis bypass (τ = 0), and the WFM stereo
    // pilot probe. None of these exist upstream; re-porting must keep them.
    this.filterTapScale = options.filterTapScale ?? 1;
    this.deemphasisBypass = false;
    this.stereoProbe = false;
    this.pilotS1 = 0;
    this.pilotS2 = 0;
    this.pilotCount = 0;
    this.pilotPower = 0;
    this.pilotLocked = false;

    this.lastI = 0;
    this.lastQ = 0;

    // Mono composite low-pass (~15 kHz) applied to the discriminator output so
    // the 19 kHz stereo pilot, 38 kHz subcarrier and 57 kHz RDS do not leak or
    // alias into the audio band on resampling.
    this.compositeFilter = null;
    this.downsampler = null;

    this.outputBuffer = null;
    this.deemphasisBuffer = null;
    this.rawFMBuffer = null;

    this.signalLevel = 0;
    this.squelchOpen = true;
    this.squelchAttack = 0.3;
    this.squelchRelease = 0.1;
    this.snapLevelPending = false;

    this.gain = this.sampleRate / (2 * Math.PI * this.maxDeviation);
    this.dcBlocker = new DCBlocker(this.sampleRate);
    this.deemphasis = new Deemphasis(this.audioSampleRate, this.deemphasisTimeConstant);
    this.agc = new AGC({ targetLevel: 0.5, attackRate: 0.01, decayRate: 0.001, maxGain: 20 });
    this.agc.setSampleRate(this.audioSampleRate);

    this.setupFilters();
  }

  setupFilters() {
    const rateRatio = this.sampleRate / this.audioSampleRate;

    this.dcBlocker.setSampleRate(this.sampleRate);
    this.agc.setSampleRate(this.audioSampleRate);

    if (Math.abs(rateRatio - 1) > 0.001) {
      this.downsampler = new Downsampler(this.sampleRate, this.audioSampleRate);

      const compositeCutoff = Math.min(15000, 0.45 * this.sampleRate);
      // The mono sum must be clean of the 19 kHz stereo pilot (and 38 kHz
      // subcarrier / 57 kHz RDS) before resampling to audio, otherwise the
      // pilot survives as a constant ~19 kHz whistle. The tight 15->19 kHz
      // gap needs a ~4.8 kHz transition, hence the high tap count: the old
      // 12 kHz-transition design left the pilot only ~25 dB down (audible).
      // Measured at 240/256 kHz: pilot ~-62 dB, 14 kHz audio ~-1.6 dB.
      // APP DEVIATION: the Radio filter-shape scales the tap count.
      let taps = Math.round(3.3 * this.sampleRate / 4800 * this.filterTapScale);
      taps = Math.max(31, Math.min(379, taps));
      if (taps % 2 === 0) {
        taps += 1;
      }
      this.compositeFilter = FIRFilter.lowPass(this.sampleRate, compositeCutoff, taps);
    } else {
      this.downsampler = null;
      this.compositeFilter = null;
    }

    this.deemphasis.setTimeConstant(this.audioSampleRate, this.deemphasisTimeConstant);
  }

  // The discriminator needs the IQ band-limited to roughly the FM channel
  // before detection; Radio decimates to this rate so out-of-channel noise and
  // adjacent stations do not collapse post-detection SNR.
  getIdealInputRate() {
    return Math.max(
      this.audioSampleRate,
      Math.min(300000, Math.round(2 * (this.maxDeviation + 16000) * 1.3)),
    );
  }

  demodulate(I, Q) {
    const len = I.length;

    if (!this.outputBuffer || this.outputBuffer.length !== len) {
      this.outputBuffer = new Float32Array(len);
    }

    let lastI = this.lastI;
    let lastQ = this.lastQ;
    let sumSquared = 0;

    for (let i = 0; i < len; i++) {
      const realPart = I[i] * lastI + Q[i] * lastQ;
      const imagPart = Q[i] * lastI - I[i] * lastQ;

      sumSquared += I[i] * I[i] + Q[i] * Q[i];

      const phase = this.fastAtan2(imagPart, realPart);

      this.outputBuffer[i] = phase * this.gain;

      lastI = I[i];
      lastQ = Q[i];
    }

    this.lastI = lastI;
    this.lastQ = lastQ;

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

    if (!this.rawFMBuffer || this.rawFMBuffer.length !== len) {
      this.rawFMBuffer = new Float32Array(len);
    }

    this.rawFMBuffer.set(this.outputBuffer);
    // APP DEVIATION: the pilot probe taps the composite BEFORE the mono
    // filter removes the 19 kHz tone it is looking for.
    if (this.stereoProbe) this.probePilot(this.rawFMBuffer);

    if (this.compositeFilter) {
      this.compositeFilter.processBlock(this.outputBuffer, this.outputBuffer);
    }

    let result = this.outputBuffer;

    if (this.downsampler) {
      result = this.downsampler.process(this.outputBuffer);
    }

    const outLen = result.length;

    if (!this.deemphasisBuffer || this.deemphasisBuffer.length < outLen) {
      this.deemphasisBuffer = new Float32Array(outLen);
    }

    const out = this.deemphasisBuffer.subarray(0, outLen);
    // APP DEVIATION: τ = 0 bypasses de-emphasis (copies straight through).
    if (this.deemphasisBypass) out.set(result);
    else this.deemphasis.processBlock(result, out);
    this.agc.processBlock(out, out);

    if (!this.squelchOpen) {
      out.fill(0);
    }

    return out;
  }

  getRawFMOutput() {
    return this.rawFMBuffer;
  }

  // --- APP DEVIATION: Radio-section controls (kept across re-ports) --------

  /** Channel-filter shape as a tap-count multiplier (0.5/1/2). */
  setFilterShape(scale) {
    const next = Number.isFinite(scale) && scale > 0 ? scale : 1;
    if (next === this.filterTapScale) return;
    this.filterTapScale = next;
    this.setupFilters();
  }

  /** De-emphasis time constant, µs (0 = off: bypass, not τ→0). */
  setDeemphasisTimeConstant(us) {
    if (!(us > 0)) {
      this.deemphasisBypass = true;
      return;
    }
    this.deemphasisBypass = false;
    this.deemphasisTimeConstant = us * 1e-6;
    this.deemphasis.setTimeConstant(this.audioSampleRate, this.deemphasisTimeConstant);
  }

  /** Enable the 19 kHz pilot probe (WFM only; the channel gates it). */
  setStereoProbe(enabled) {
    this.stereoProbe = enabled === true;
    if (!this.stereoProbe) {
      this.pilotS1 = 0;
      this.pilotS2 = 0;
      this.pilotCount = 0;
      this.pilotPower = 0;
      this.pilotLocked = false;
    }
  }

  /** True once the running Goertzel sees a steady 19 kHz pilot. */
  isPilotLocked() {
    return this.pilotLocked;
  }

  // Running Goertzel at the discriminator rate, evaluated every 16384
  // samples (~70 ms at 240 kHz). The pilot carries ~1% of a fully deviated
  // signal, but mono audio holds nothing at exactly 19 kHz, so a 2×
  // energy-ratio locks reliably; unlock needs a drop below 1.2×.
  probePilot(composite) {
    const coeff = 2 * Math.cos((2 * Math.PI * 19000) / this.sampleRate);
    let s1 = this.pilotS1;
    let s2 = this.pilotS2;
    let power = this.pilotPower;
    let count = this.pilotCount;
    for (let i = 0; i < composite.length; i++) {
      const x = composite[i];
      const s0 = x + coeff * s1 - s2;
      s2 = s1;
      s1 = s0;
      power += x * x;
      count += 1;
      if (count >= 16384) {
        const tone = s1 * s1 + s2 * s2 - coeff * s1 * s2;
        // Tone energy over total block energy (== tonePower / meanPower·N).
        const ratio = tone / Math.max(power, 1e-9);
        if (!this.pilotLocked && tone > 50 && ratio > 2) this.pilotLocked = true;
        else if (this.pilotLocked && (tone <= 50 || ratio < 1.2)) this.pilotLocked = false;
        s1 = 0;
        s2 = 0;
        power = 0;
        count = 0;
      }
    }
    this.pilotS1 = s1;
    this.pilotS2 = s2;
    this.pilotPower = power;
    this.pilotCount = count;
  }

  fastAtan2(y, x) {
    const absX = Math.abs(x);
    const absY = Math.abs(y);

    const a = Math.min(absX, absY);
    const b = Math.max(absX, absY);

    if (b === 0) {
      return 0;
    }

    const ratio = a / b;
    const ratio2 = ratio * ratio;

    let angle = ratio * (0.9998660 + ratio2 * (-0.3302995 + ratio2 * (0.1801410 + ratio2 * (-0.0851330 + ratio2 * 0.0208351))));

    if (absY > absX) {
      angle = Math.PI / 2 - angle;
    }

    if (x < 0) {
      angle = Math.PI - angle;
    }

    if (y < 0) {
      angle = -angle;
    }

    return angle;
  }

  setSampleRate(sampleRate) {
    this.sampleRate = sampleRate;
    this.gain = this.sampleRate / (2 * Math.PI * this.maxDeviation);

    this.setupFilters();
  }

  getSampleRate() {
    return this.sampleRate;
  }

  setMaxDeviation(deviation) {
    this.maxDeviation = deviation;
    this.gain = this.sampleRate / (2 * Math.PI * this.maxDeviation);
  }

  getMaxDeviation() {
    return this.maxDeviation;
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
    this.lastI = 0;
    this.lastQ = 0;
    this.dcBlocker.reset();
    this.deemphasis.reset();
    this.agc.reset();

    if (this.compositeFilter) {
      this.compositeFilter.reset();
    }

    if (this.downsampler) {
      this.downsampler.reset();
    }
  }
}

export class NBFMDemodulator extends FMDemodulator {
  constructor(options) {
    super({
      ...options,
      maxDeviation: options.maxDeviation ?? 5000,
    });
  }
}

export class WBFMDemodulator extends FMDemodulator {
  constructor(options) {
    super({
      ...options,
      maxDeviation: options.maxDeviation ?? 75000,
    });
  }
}
