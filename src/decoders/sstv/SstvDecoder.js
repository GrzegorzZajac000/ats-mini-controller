// Streaming SSTV decoder (Martin M1/M2, Scottie S1/S2).
//
// Pure DSP — no browser dependencies. Feed arbitrary-length Float32Array
// PCM via process(); decoded image rows are delivered through onLine()
// as Uint8ClampedArray RGB rows, so the browser layer can paint a canvas
// progressively and Node tests can compare pixels.
//
// Pipeline: FM discriminator (complex mixer + I/Q low-pass + phase
// difference) → decimated instantaneous-frequency track → VIS header
// detection (1900 Hz leader, 1200 Hz start bit, 7 data bits + even
// parity at 30 ms/bit) → per-line scan segment demodulation with
// per-line sync re-alignment (slant correction).

import { FmDemodulator } from '../dsp.js';
import { SSTV_MODES, lineDurationMs, freqToLevel } from './modes.js';

const TARGET_DEMOD_RATE = 12000;

export default class SstvDecoder {
  /**
   * @param {object} options Decoder options
   * @param {number} options.sampleRate Input sample rate in Hz
   * @param {(y: number, rgbRow: Uint8ClampedArray, mode: object) => void} [options.onLine] Called per decoded image row (RGB, width*3 bytes)
   * @param {(status: object) => void} [options.onStatus] Called on state changes ({state, mode?, vis?, line?})
   * @param {(mode: object) => void} [options.onComplete] Called when a full image finished
   * @param {string|null} [options.fixedModeKey] Force a mode key (e.g. 'MARTIN_M1') when the VIS code is unreadable/unknown
   */
  constructor({ sampleRate, onLine, onStatus, onComplete, fixedModeKey = null } = {}) {
    this.sampleRate = sampleRate;
    this.onLine = onLine;
    this.onStatus = onStatus;
    this.onComplete = onComplete;
    this.fixedModeKey = fixedModeKey;
    this.decim = Math.max(1, Math.round(sampleRate / TARGET_DEMOD_RATE));
    this.demodRate = sampleRate / this.decim;
    this.reset();
  }

  /** Reset all state and return to VIS search. */
  reset() {
    this.demod = new FmDemodulator(this.sampleRate, 1700, 700);
    this.freq = new Float32Array(1 << 16);
    this.freqLen = 0; // valid samples in this.freq
    this.freqBase = 0; // absolute index of freq[0]
    this.decimAcc = 0;
    this.decimCount = 0;
    this.state = 'search';
    this.cursor = 0; // absolute demod index for VIS search
    this.mode = null;
    this.imageStart = 0; // absolute demod index of first line
    this.nextLine = 0;
    this.slant = 0; // accumulated timing correction in demod samples
    this.scratchFreq = null;
    this.scratchMag = null;
  }

  /** @param {string|null} key Forced mode key or null for VIS auto-detect */
  setFixedMode(key) {
    this.fixedModeKey = key;
  }

  /** @private ms -> demod samples */
  ms(v) {
    return (v / 1000) * this.demodRate;
  }

  /**
   * Feed PCM samples.
   * @param {Float32Array} samples Input PCM block (any length)
   */
  process(samples) {
    // FM-demodulate at the input rate, then decimate by averaging
    if (!this.scratchFreq || this.scratchFreq.length < samples.length) {
      this.scratchFreq = new Float32Array(samples.length);
    }
    this.demod.process(samples, this.scratchFreq);
    for (let i = 0; i < samples.length; i++) {
      this.decimAcc += this.scratchFreq[i];
      if (++this.decimCount === this.decim) {
        this.pushFreq(this.decimAcc / this.decim);
        this.decimAcc = 0;
        this.decimCount = 0;
      }
    }

    if (this.state === 'search') this.searchVis();
    if (this.state === 'image') this.processImage();
    this.trim();
  }

  /** @private */
  pushFreq(f) {
    if (this.freqLen === this.freq.length) {
      const next = new Float32Array(this.freq.length * 2);
      next.set(this.freq, 0);
      this.freq = next;
    }
    this.freq[this.freqLen++] = f;
  }

  /** @private Absolute end index of the freq track. */
  get end() {
    return this.freqBase + this.freqLen;
  }

  /** @private Mean frequency over [a, b) absolute (float) indices. */
  meanFreq(a, b) {
    let from = Math.round(a) - this.freqBase;
    let to = Math.round(b) - this.freqBase;
    if (from < 0) from = 0;
    if (to > this.freqLen) to = this.freqLen;
    if (to <= from) return 0;
    let sum = 0;
    for (let i = from; i < to; i++) sum += this.freq[i];
    return sum / (to - from);
  }

  /** @private */
  emitStatus(extra) {
    if (this.onStatus) {
      this.onStatus({ state: this.state, mode: this.mode, line: this.nextLine, ...extra });
    }
  }

  /** @private VIS header search over the freq track. */
  searchVis() {
    const bit = this.ms(30);
    const leader = this.ms(150);
    const need = leader + bit * 10 + this.ms(10);
    if (this.cursor < this.freqBase + leader) this.cursor = this.freqBase + leader;

    while (this.cursor + need - leader < this.end) {
      const i = this.cursor;
      // Falling edge below 1550 Hz right after a stretch of 1900 Hz leader?
      const before = this.meanFreq(i - this.ms(4), i);
      const after = this.meanFreq(i, i + this.ms(4));
      if (!(before > 1550 && after <= 1550)) {
        this.cursor++;
        continue;
      }
      const leaderMean = this.meanFreq(i - leader, i - this.ms(4));
      if (Math.abs(leaderMean - 1900) > 70) {
        this.cursor++;
        continue;
      }
      // Start bit: ~1200 Hz for 30 ms
      const startMean = this.meanFreq(i + this.ms(6), i + this.ms(24));
      if (Math.abs(startMean - 1200) > 120) {
        this.cursor++;
        continue;
      }
      // 7 data bits (LSB first) + even parity, 1 = 1100 Hz, 0 = 1300 Hz
      let vis = 0;
      let ones = 0;
      let valid = true;
      for (let k = 0; k < 8; k++) {
        const c = i + bit * (1 + k) + bit / 2;
        const f = this.meanFreq(c - this.ms(9), c + this.ms(9));
        if (Math.abs(f - 1200) > 180) {
          valid = false;
          break;
        }
        const b = f < 1200 ? 1 : 0;
        if (b) ones++;
        if (k < 7) vis |= b << k;
      }
      const stopMean = this.meanFreq(i + bit * 9 + this.ms(6), i + bit * 9 + this.ms(24));
      if (!valid || Math.abs(stopMean - 1200) > 120 || ones % 2 !== 0) {
        this.cursor += Math.round(this.ms(5));
        continue;
      }

      let mode = SSTV_MODES[vis];
      if (!mode && this.fixedModeKey) {
        mode = Object.values(SSTV_MODES).find(m => m.key === this.fixedModeKey);
      }
      if (!mode) {
        this.emitStatus({ unknownVis: vis });
        this.cursor += Math.round(bit * 10);
        continue;
      }

      this.mode = mode;
      this.state = 'image';
      this.imageStart = i + bit * 10 + this.ms(mode.preambleMs);
      this.nextLine = 0;
      this.slant = 0;
      this.rowR = new Uint8ClampedArray(mode.width);
      this.rowG = new Uint8ClampedArray(mode.width);
      this.rowB = new Uint8ClampedArray(mode.width);
      this.emitStatus({ vis });
      return;
    }
  }

  /** @private Decode all lines whose samples are fully available. */
  processImage() {
    const mode = this.mode;
    const lineDur = this.ms(lineDurationMs(mode));
    while (this.nextLine < mode.height) {
      const lineStart = this.imageStart + this.nextLine * lineDur + this.slant;
      if (lineStart + lineDur + this.ms(3) > this.end) return; // wait for more audio

      this.realign(lineStart);
      const start = this.imageStart + this.nextLine * lineDur + this.slant;

      let off = 0;
      for (const seg of mode.segments) {
        const segDur = this.ms(seg.ms);
        if (seg.type === 'scan') {
          const px = segDur / mode.width;
          const row = seg.channel === 0 ? this.rowR : seg.channel === 1 ? this.rowG : this.rowB;
          for (let x = 0; x < mode.width; x++) {
            const a = start + off + x * px;
            row[x] = freqToLevel(this.meanFreq(a, a + px));
          }
        }
        off += segDur;
      }

      const rgb = new Uint8ClampedArray(mode.width * 3);
      for (let x = 0; x < mode.width; x++) {
        rgb[x * 3] = this.rowR[x];
        rgb[x * 3 + 1] = this.rowG[x];
        rgb[x * 3 + 2] = this.rowB[x];
      }
      if (this.onLine) this.onLine(this.nextLine, rgb, mode);
      this.nextLine++;
      if (this.nextLine % 16 === 0) this.emitStatus({});
    }

    // Image complete
    this.state = 'search';
    this.cursor = this.imageStart + mode.height * lineDur + this.slant;
    this.emitStatus({ complete: true });
    if (this.onComplete) this.onComplete(mode);
    this.mode = null;
  }

  /**
   * @private Slant correction: find the 1200 Hz sync pulse near its
   * expected in-line position and nudge the timing offset toward it.
   */
  realign(lineStart) {
    const { syncAt } = this.mode;
    const syncDur = this.ms(syncAt.ms);
    const expCenter = lineStart + this.ms(syncAt.offsetMs) + syncDur / 2;
    const win = this.ms(2.5) + syncDur / 2;
    let sum = 0;
    let count = 0;
    for (let i = Math.round(expCenter - win); i < Math.round(expCenter + win); i++) {
      const li = i - this.freqBase;
      if (li < 0 || li >= this.freqLen) continue;
      if (this.freq[li] < 1350) {
        sum += i;
        count++;
      }
    }
    // Require at least half the sync pulse to be visible
    if (count >= syncDur * 0.5) {
      const err = sum / count - expCenter;
      this.slant += err * 0.5;
    }
  }

  /** @private Drop freq-track history the decoder no longer needs. */
  trim() {
    let keepFrom;
    if (this.state === 'search') {
      keepFrom = this.end - Math.round(this.ms(1200)); // leader + VIS + slack
    } else {
      const lineDur = this.ms(lineDurationMs(this.mode));
      keepFrom = Math.floor(this.imageStart + this.nextLine * lineDur + this.slant - this.ms(30));
    }
    if (keepFrom > this.freqBase + (1 << 15)) {
      const drop = keepFrom - this.freqBase;
      this.freq.copyWithin(0, drop, this.freqLen);
      this.freqLen -= drop;
      this.freqBase = keepFrom;
    }
  }
}
