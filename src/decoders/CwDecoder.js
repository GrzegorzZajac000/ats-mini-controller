// Streaming CW (Morse) decoder.
//
// Pure DSP — no browser dependencies. Feed arbitrary-length Float32Array
// PCM blocks via process(); decoded text is returned incrementally (and
// via the optional onText callback). Runs unchanged in Node.
//
// Pipeline: Goertzel tone power at the selected pitch over short blocks →
// adaptive threshold with hysteresis (decaying peak vs noise-floor EMA,
// geometric-mean midpoint) → mark/space run lengths → adaptive dit
// ("unit") estimation with bootstrap re-classification → Morse lookup.

import { goertzelPower } from './dsp.js';
import { MORSE_TO_CHAR } from './morse.js';

const BLOCK_SECONDS = 0.008; // 8 ms analysis blocks
const MIN_SNR_RATIO = 10; // peak/noise-floor ratio required to consider any tone present
const WARMUP_BLOCKS = 25; // ~200 ms of noise-floor calibration before keying is allowed
// Until a tone is established the floor also follows a low quantile of the
// last FLOOR_WINDOW block powers: an EMA of every block learns a
// key-down as noise when a run starts mid-transmission and then never sees
// the tone stand 10x above it. The quantile falls in the key-up blocks; for
// noise alone (block power ~ exponential) the 20th percentile is 0.223 x the
// mean, so it is divided by that to estimate the mean.
const FLOOR_WINDOW = 64; // ~0.5 s of blocks
const FLOOR_QUANTILE = 0.2;
const FLOOR_QUANTILE_TO_MEAN = -Math.log(1 - FLOOR_QUANTILE);

export default class CwDecoder {
  /**
   * @param {object} options Decoder options
   * @param {number} options.sampleRate Input sample rate in Hz
   * @param {number} [options.pitch] CW tone pitch in Hz
   * @param {(text: string) => void} [options.onText] Called with each newly decoded text fragment
   */
  constructor({ sampleRate, pitch = 700, onText } = {}) {
    this.sampleRate = sampleRate;
    this.pitch = pitch;
    this.onText = onText;
    this.blockSize = Math.max(16, Math.round(sampleRate * BLOCK_SECONDS));
    this.blockMs = (this.blockSize / sampleRate) * 1000;
    this.reset();
  }

  /** Reset all adaptive state (keeps pitch and sample rate). */
  reset() {
    this.peak = 0;
    this.noiseEma = null;
    this.blockCount = 0;
    this.keyed = false;
    this.runBlocks = 0;
    this.unit = null; // dit length in blocks
    this.symbolMarks = []; // pending {blocks, gapBefore} mark records
    this.currentGap = 0; // space run (blocks) preceding the mark in progress
    this.spaceEmitted = true; // avoid leading/duplicate spaces
    this.symbolFlushed = true;
    this.residual = new Float32Array(0);
    this.signal = false;
    this.powers = new Float64Array(FLOOR_WINDOW);
    this.sorted = new Float64Array(FLOOR_WINDOW);
    this.powerCount = 0;
  }

  /** @private Low-quantile estimate of the noise mean over the last blocks. */
  lowFloor() {
    const n = Math.min(this.powerCount, FLOOR_WINDOW);
    const sorted = this.sorted.subarray(0, n);
    sorted.set(this.powers.subarray(0, n));
    sorted.sort();
    return sorted[Math.floor(n * FLOOR_QUANTILE)] / FLOOR_QUANTILE_TO_MEAN;
  }

  /** @param {number} freq New tone pitch in Hz */
  setPitch(freq) {
    this.pitch = freq;
  }

  /** @returns {number|null} Current WPM estimate (PARIS), or null before lock */
  get wpm() {
    if (this.unit == null) return null;
    return Math.round(1200 / (this.unit * this.blockMs));
  }

  /** @returns {number} Rough tone SNR estimate in dB (for a lock indicator) */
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
    let buf;
    if (this.residual.length > 0) {
      buf = new Float32Array(this.residual.length + samples.length);
      buf.set(this.residual, 0);
      buf.set(samples, this.residual.length);
    } else {
      buf = samples;
    }
    let out = '';
    let offset = 0;
    while (offset + this.blockSize <= buf.length) {
      out += this.processBlock(buf, offset);
      offset += this.blockSize;
    }
    this.residual = buf.subarray(offset).slice();
    if (out && this.onText) this.onText(out);
    return out;
  }

  /**
   * End of stream: close the pending mark/space and decode what remains.
   * @returns {string} Final decoded text fragment (may be empty)
   */
  flush() {
    let out = '';
    if (this.keyed && this.runBlocks > 0) {
      this.pushMark(this.runBlocks);
      this.keyed = false;
    }
    out += this.flushSymbol();
    if (out && this.onText) this.onText(out);
    return out;
  }

  /** @private */
  processBlock(buf, offset) {
    const p = goertzelPower(buf, offset, this.blockSize, this.pitch, this.sampleRate)
      / this.blockSize;
    this.blockCount++;

    // Peak decays over ~1.5 s; the noise floor is an EMA of off-blocks.
    this.peak = Math.max(p, this.peak * 0.995);
    if (this.noiseEma == null) this.noiseEma = p;
    this.powers[this.powerCount % FLOOR_WINDOW] = p;
    this.powerCount++;
    if (!this.signal) this.noiseEma = Math.min(this.noiseEma, this.lowFloor());

    // Relative floor: on a clean signal the measured noise EMA collapses to
    // ~zero during key-up, which would drag the hysteresis thresholds down
    // and merge marks across short gaps. Never let the floor drop more than
    // 30 dB below the peak.
    const floor = Math.max(this.noiseEma, this.peak * 1e-3, 1e-12);
    const haveSignal = this.blockCount > WARMUP_BLOCKS && this.peak > floor * MIN_SNR_RATIO;
    this.signal = haveSignal;
    // Geometric-mean midpoint between tone peak and noise floor, with
    // asymmetric hysteresis around it.
    const mid = Math.sqrt(this.peak * floor);
    const thrOn = mid * 2;
    const thrOff = mid * 0.5;

    const on = haveSignal && (this.keyed ? p > thrOff : p > thrOn);
    if (!on) {
      // Track the noise floor from unkeyed blocks only.
      this.noiseEma = this.noiseEma * 0.98 + p * 0.02;
    }

    let out = '';
    if (on === this.keyed) {
      this.runBlocks++;
      if (!this.keyed && this.unit != null) {
        // Streaming gap emission: decode the pending symbol once the gap is
        // clearly a character boundary, and emit a word space once it is
        // clearly a word boundary — without waiting for the next mark.
        if (this.runBlocks === Math.ceil(this.unit * 2.5)) {
          out += this.flushSymbol();
        } else if (this.runBlocks === Math.ceil(this.unit * 5.5)) {
          out += this.emitSpace();
        }
      }
      return out;
    }

    // Transition
    if (this.keyed) {
      // Mark ended
      this.pushMark(this.runBlocks, this.currentGap);
    } else {
      // Mark begins: remember the gap that preceded it
      this.currentGap = this.runBlocks;
      if (this.unit != null && this.runBlocks > 0 && !this.symbolFlushed) {
        // Space ended before the streaming thresholds fired (short gaps)
        if (this.runBlocks >= this.unit * 2.5) {
          out += this.flushSymbol();
          if (this.runBlocks >= this.unit * 5.5) out += this.emitSpace();
        }
      }
    }
    this.keyed = on;
    this.runBlocks = 1;
    return out;
  }

  /** @private */
  pushMark(blocks, gapBefore) {
    // Ignore sub-5ms glitches
    if (blocks * this.blockMs < 5) return;
    if (this.unit == null || blocks < this.unit * 0.5) {
      // First mark, or a mark much shorter than the current unit (the
      // bootstrap mark was a dah): (re)base the unit on this mark.
      this.unit = blocks;
    }
    const isDah = blocks >= this.unit * 2;
    // Track speed drift: dits update the unit directly, dahs via /3
    this.unit = this.unit * 0.8 + (isDah ? blocks / 3 : blocks) * 0.2;
    this.symbolMarks.push({ blocks, gapBefore: this.symbolMarks.length === 0 ? 0 : gapBefore });
    this.symbolFlushed = false;
    this.spaceEmitted = false;
  }

  /** @private */
  flushSymbol() {
    if (this.symbolFlushed || this.symbolMarks.length === 0) {
      this.symbolMarks = [];
      this.symbolFlushed = true;
      return '';
    }
    // Classify the whole pending buffer with the final unit estimate, so a
    // dah-first bootstrap (e.g. leading "C" or "T E") is classified — and
    // split into characters — correctly even though the unit was unknown
    // while the marks were collected.
    let out = '';
    let symbol = '';
    for (const { blocks, gapBefore } of this.symbolMarks) {
      if (symbol !== '' && gapBefore >= this.unit * 2) {
        out += MORSE_TO_CHAR[symbol] ?? '';
        if (gapBefore >= this.unit * 5) out += ' ';
        symbol = '';
      }
      symbol += blocks >= this.unit * 2 ? '-' : '.';
    }
    if (symbol !== '') out += MORSE_TO_CHAR[symbol] ?? '';
    this.symbolMarks = [];
    this.symbolFlushed = true;
    return out;
  }

  /** @private */
  emitSpace() {
    if (this.spaceEmitted) return '';
    this.spaceEmitted = true;
    return ' ';
  }
}
