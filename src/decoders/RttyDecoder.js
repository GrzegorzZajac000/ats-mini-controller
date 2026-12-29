// Streaming RTTY (Baudot FSK) decoder.
//
// Pure DSP — no browser dependencies. Feed arbitrary-length Float32Array
// PCM blocks via process(); decoded text is returned incrementally.
//
// Pipeline: dual Goertzel filters (mark/space) at a hop of 1/8 bit →
// normalized soft discriminator (Pmark−Pspace)/(Pmark+Pspace) → UART-style
// start-bit framing (start=space, 5 data bits LSB-first, stop=mark) →
// ITA2/Baudot with letters/figures shift state.
//
// The amateur HF convention is honoured: with the radio in LSB, the audio
// MARK tone is the LOWER frequency (e.g. 2125 Hz mark / 2295 Hz space).
// `reverse` swaps mark and space for USB reception or inverted signals.

import { goertzelPower } from './dsp.js';
import { LETTERS, FIGURES, LTRS_SHIFT, FIGS_SHIFT } from './baudot.js';

const HOPS_PER_BIT = 8;
const MIN_SIGNAL_RATIO = 10; // (Pm+Ps) peak over noise floor to consider a signal present

export default class RttyDecoder {
  /**
   * @param {object} options Decoder options
   * @param {number} options.sampleRate Input sample rate in Hz
   * @param {number} [options.baud] Baud rate (45.45, 50 or 75)
   * @param {number} [options.shift] Mark/space shift in Hz (170, 450 or 850)
   * @param {number} [options.centerFreq] Center of the FSK pair in Hz
   * @param {boolean} [options.reverse] Swap mark and space tones
   * @param {(text: string) => void} [options.onText] Called with each newly decoded fragment
   */
  constructor({ sampleRate, baud = 45.45, shift = 170, centerFreq = 1000, reverse = false, onText } = {}) {
    this.sampleRate = sampleRate;
    this.onText = onText;
    this.configure({ baud, shift, centerFreq, reverse });
  }

  /** Reconfigure baud/shift/center/reverse; resets all decoding state. */
  configure({ baud = this.baud, shift = this.shift, centerFreq = this.centerFreq, reverse = this.reverse } = {}) {
    this.baud = baud;
    this.shift = shift;
    this.centerFreq = centerFreq;
    this.reverse = reverse;
    const lower = centerFreq - shift / 2;
    const upper = centerFreq + shift / 2;
    this.markFreq = reverse ? upper : lower;
    this.spaceFreq = reverse ? lower : upper;
    this.samplesPerBit = this.sampleRate / baud;
    this.hop = Math.max(4, Math.round(this.samplesPerBit / HOPS_PER_BIT));
    this.window = Math.round(this.samplesPerBit);
    this.reset();
  }

  /** Reset decoding state (keeps configuration). */
  reset() {
    this.buf = new Float32Array(0);
    this.bufStart = 0; // absolute sample index of buf[0]
    this.soft = []; // soft discriminator values, one per hop
    this.softStart = 0; // absolute hop index of soft[0]
    this.nextHop = 0; // next absolute hop index to compute
    this.figs = false;
    this.idle = true;
    this.cursor = 0; // absolute hop index where the framing scan resumes
    this.peak = 0;
    this.noiseEma = null;
    this.totalEma = 0;
    this.hopCount = 0;
    this.signalPresent = false;
  }

  /** @returns {number} Rough signal SNR estimate in dB (for a lock indicator) */
  get snrDb() {
    if (this.noiseEma == null || this.peak <= 0) return 0;
    return 10 * Math.log10(this.peak / Math.max(this.noiseEma, 1e-12));
  }

  /**
   * Feed PCM samples.
   * @param {Float32Array} samples Input PCM block (any length)
   * @returns {string} Newly decoded text (may be empty)
   */
  process(samples) {
    // Append to the internal buffer
    const merged = new Float32Array(this.buf.length + samples.length);
    merged.set(this.buf, 0);
    merged.set(samples, this.buf.length);
    this.buf = merged;

    // Compute soft values for every complete window
    while ((this.nextHop * this.hop + this.window) - this.bufStart <= this.buf.length) {
      const local = this.nextHop * this.hop - this.bufStart;
      const pm = goertzelPower(this.buf, local, this.window, this.markFreq, this.sampleRate);
      const ps = goertzelPower(this.buf, local, this.window, this.spaceFreq, this.sampleRate);
      const total = pm + ps;

      // Signal gate bookkeeping. The gate compares a smoothed level against
      // a noise-floor EMA; smoothing keeps single noise peaks (exponential
      // tail) from opening the gate and producing phantom characters.
      this.hopCount++;
      this.peak = Math.max(total, this.peak * 0.998);
      if (this.noiseEma == null) this.noiseEma = total;
      this.totalEma = this.totalEma * 0.7 + total * 0.3;
      const floor = Math.max(this.noiseEma, this.peak * 1e-3, 1e-12);
      const wasPresent = this.signalPresent;
      this.signalPresent = this.hopCount > HOPS_PER_BIT * 4
        && this.peak > floor * MIN_SIGNAL_RATIO
        && this.totalEma > floor * 3;
      if (!this.signalPresent) this.noiseEma = this.noiseEma * 0.99 + total * 0.01;
      if (this.signalPresent && !wasPresent) {
        // Gate just opened: let the discriminator settle for two bit periods
        // before allowing a start-bit edge to be detected.
        this.cursor = Math.max(this.cursor, this.nextHop + HOPS_PER_BIT * 2);
      }

      this.soft.push(this.signalPresent ? (pm - ps) / (total + 1e-12) : 0);
      this.nextHop++;
    }

    const out = this.scanFrames();

    // Trim consumed data, keep two characters of history
    const keepHops = HOPS_PER_BIT * 16;
    const trimTo = Math.max(0, this.cursor - keepHops);
    if (trimTo > this.softStart) {
      this.soft.splice(0, trimTo - this.softStart);
      this.softStart = trimTo;
      const sampleTrim = trimTo * this.hop;
      if (sampleTrim > this.bufStart) {
        this.buf = this.buf.subarray(sampleTrim - this.bufStart).slice();
        this.bufStart = sampleTrim;
      }
    }

    if (out && this.onText) this.onText(out);
    return out;
  }

  /** @private Mean of soft values over [from, to) absolute hop indices. */
  softMean(from, to) {
    let sum = 0;
    let n = 0;
    for (let h = Math.round(from); h < Math.round(to); h++) {
      const i = h - this.softStart;
      if (i >= 0 && i < this.soft.length) {
        sum += this.soft[i];
        n++;
      }
    }
    return n > 0 ? sum / n : 0;
  }

  /** @private */
  scanFrames() {
    let out = '';
    const B = HOPS_PER_BIT;
    const lastHop = this.softStart + this.soft.length;
    if (this.cursor < this.softStart) this.cursor = this.softStart;

    // A full frame needs 1 start + 5 data + 1.5 stop bits of soft data
    while (this.cursor + B * 8 <= lastHop) {
      const h = this.cursor;
      const i = h - this.softStart;
      const prev = this.soft[i];
      const next = this.soft[i + 1];
      // Idle is mark (+); a start bit begins with a +→− transition
      if (!(prev > 0 && next <= 0)) {
        this.cursor++;
        continue;
      }
      const startMean = this.softMean(h + 1 + B * 0.25, h + 1 + B * 0.75);
      if (startMean > -0.1) {
        this.cursor++;
        continue;
      }
      // Sample the 5 data bits (LSB first) at their centers
      let code = 0;
      for (let bit = 0; bit < 5; bit++) {
        const center = h + 1 + B * (1.5 + bit);
        const v = this.softMean(center - B * 0.25, center + B * 0.25);
        if (v > 0) code |= 1 << bit; // mark = 1
      }
      // Verify the stop bit is mark, otherwise treat as a false start
      const stopMean = this.softMean(h + 1 + B * 6.25, h + 1 + B * 6.75);
      if (stopMean < 0) {
        this.cursor++;
        continue;
      }
      out += this.emitCode(code);
      // Jump to just before the end of the stop bit so the next +→−
      // transition (next start bit) is caught
      this.cursor = h + 1 + Math.round(B * 6.5);
    }
    return out;
  }

  /** @private */
  emitCode(code) {
    if (code === LTRS_SHIFT) {
      this.figs = false;
      return '';
    }
    if (code === FIGS_SHIFT) {
      this.figs = true;
      return '';
    }
    const ch = (this.figs ? FIGURES : LETTERS)[code];
    if (ch === '\0' || ch === '\r' || ch === '\x07') return '';
    return ch;
  }
}
