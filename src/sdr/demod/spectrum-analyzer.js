// App code, first written in the author's webusb_rtlsdr prototype
// (unpublished). TypeScript types became JSDoc.

import { FFT } from '../dsp/fft.js';
import { blackmanHarris } from '../dsp/window-functions.js';

/**
 * @typedef {Object} SpectrumData
 * @property {Float32Array} frequencies
 * @property {Float32Array} magnitudes
 * @property {number} centerFrequency
 * @property {number} sampleRate
 */

export class SpectrumAnalyzer {
  constructor(fftSize = 2048) {
    this.fftSize = fftSize;
    this.fft = FFT.ofLength(fftSize);
    this.fft.setWindow(blackmanHarris);

    this.realBuffer = new Float32Array(this.fft.length);
    this.imagBuffer = new Float32Array(this.fft.length);
    this.realOut = new Float32Array(this.fft.length);
    this.imagOut = new Float32Array(this.fft.length);
    this.magnitudeBuffer = new Float32Array(this.fft.length);
    this.averagingBuffer = null;
    this.averagingAlpha = 0.3;
    this.centerFrequency = 0;
    this.sampleRate = 0;
  }

  setFFTSize(size) {
    if (size !== this.fftSize) {
      this.fftSize = size;
      this.fft = FFT.ofLength(size);
      this.fft.setWindow(blackmanHarris);

      this.realBuffer = new Float32Array(this.fft.length);
      this.imagBuffer = new Float32Array(this.fft.length);
      this.realOut = new Float32Array(this.fft.length);
      this.imagOut = new Float32Array(this.fft.length);
      this.magnitudeBuffer = new Float32Array(this.fft.length);
      this.averagingBuffer = null;
    }
  }

  // alpha is the EMA weight of the NEW frame: 1 = no averaging, small values
  // = heavy averaging. A positive floor keeps the display from freezing.
  setAveraging(alpha) {
    this.averagingAlpha = Math.max(0.01, Math.min(1, alpha));
  }

  analyze(I, Q, centerFrequency, sampleRate) {
    this.centerFrequency = centerFrequency;
    this.sampleRate = sampleRate;

    const len = Math.min(I.length, this.fft.length);

    for (let i = 0; i < len; i++) {
      this.realBuffer[i] = I[i];
      this.imagBuffer[i] = Q[i];
    }

    for (let i = len; i < this.fft.length; i++) {
      this.realBuffer[i] = 0;
      this.imagBuffer[i] = 0;
    }

    this.fft.transform(this.realBuffer, this.imagBuffer, this.realOut, this.imagOut);
    this.fft.getMagnitudeDb(this.realOut, this.imagOut, this.magnitudeBuffer);
    this.fft.shiftToCenter(this.magnitudeBuffer);

    let magnitudes;

    if (this.averagingAlpha < 1) {
      // Lazily (re)create the averaging buffer, seeded from the current
      // frame so a fresh buffer does not average against zeros (0 dB is
      // near full scale for this display) and an FFT-size change simply
      // reseeds instead of disabling averaging.
      if (!this.averagingBuffer || this.averagingBuffer.length !== this.fft.length) {
        this.averagingBuffer = new Float32Array(this.magnitudeBuffer);
      } else {
        for (let i = 0; i < this.fft.length; i++) {
          this.averagingBuffer[i] = this.averagingAlpha * this.magnitudeBuffer[i]
            + (1 - this.averagingAlpha) * this.averagingBuffer[i];
        }
      }

      magnitudes = new Float32Array(this.averagingBuffer);
    } else {
      magnitudes = new Float32Array(this.magnitudeBuffer);
    }

    const frequencies = this.calculateFrequencies();

    return {
      frequencies,
      magnitudes,
      centerFrequency,
      sampleRate,
    };
  }

  calculateFrequencies() {
    const frequencies = new Float32Array(this.fft.length);
    const binWidth = this.sampleRate / this.fft.length;
    const halfLength = this.fft.length / 2;

    for (let i = 0; i < this.fft.length; i++) {
      frequencies[i] = this.centerFrequency + (i - halfLength) * binWidth;
    }

    return frequencies;
  }

  getPeakFrequency(data) {
    let maxIndex = 0;
    let maxValue = data.magnitudes[0];

    for (let i = 1; i < data.magnitudes.length; i++) {
      if (data.magnitudes[i] > maxValue) {
        maxValue = data.magnitudes[i];
        maxIndex = i;
      }
    }

    return {
      frequency: data.frequencies[maxIndex],
      magnitude: maxValue,
    };
  }

  getAveragePower(data) {
    let sum = 0;

    for (let i = 0; i < data.magnitudes.length; i++) {
      sum += Math.pow(10, data.magnitudes[i] / 10);
    }

    return 10 * Math.log10(sum / data.magnitudes.length);
  }

  reset() {
    this.realBuffer.fill(0);
    this.imagBuffer.fill(0);
    this.realOut.fill(0);
    this.imagOut.fill(0);
    this.magnitudeBuffer.fill(0);

    if (this.averagingBuffer) {
      this.averagingBuffer.fill(0);
    }
  }

  getFFTSize() {
    return this.fft.length;
  }

  getBinWidth() {
    return this.sampleRate / this.fft.length;
  }
}
