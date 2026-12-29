// SSTV test-signal generator: RGB image -> VIS header + scanline FM PCM.

import {
  SSTV_MODES, SSTV_VIS_BY_KEY, levelToFreq,
} from '../../../src/decoders/sstv/modes.js';

/**
 * Phase-continuous frequency synthesizer.
 */
class Synth {
  constructor(sampleRate, amplitude) {
    this.sampleRate = sampleRate;
    this.amplitude = amplitude;
    this.phase = 0;
    this.chunks = [];
    this.carryMs = 0; // fractional-sample carry so long images don't drift
  }

  /** Emit `ms` milliseconds of a constant frequency. */
  tone(freq, ms) {
    const exact = ((ms + this.carryMs) / 1000) * this.sampleRate;
    const n = Math.floor(exact);
    this.carryMs = ((exact - n) / this.sampleRate) * 1000;
    const omega = (2 * Math.PI * freq) / this.sampleRate;
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      out[i] = this.amplitude * Math.sin(this.phase);
      this.phase += omega;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
    }
    this.chunks.push(out);
  }

  result() {
    const total = this.chunks.reduce((s, c) => s + c.length, 0);
    const out = new Float32Array(total);
    let off = 0;
    for (const c of this.chunks) {
      out.set(c, off);
      off += c.length;
    }
    return out;
  }
}

/**
 * Encode an RGB image as an SSTV transmission (VIS header + scanlines).
 * @param {Uint8Array|Uint8ClampedArray} rgb Pixel data, width*height*3 bytes
 * @param {object} options Generator options
 * @param {number} options.sampleRate Sample rate in Hz
 * @param {string} [options.modeKey] Mode key ('MARTIN_M1', 'MARTIN_M2', 'SCOTTIE_S1', 'SCOTTIE_S2')
 * @param {number} [options.amplitude] Peak amplitude
 * @returns {Float32Array} PCM samples
 */
export function encodeSstv(rgb, { sampleRate, modeKey = 'MARTIN_M1', amplitude = 0.8 } = {}) {
  const vis = SSTV_VIS_BY_KEY[modeKey];
  const mode = SSTV_MODES[vis];
  if (!mode) throw new Error(`Unknown SSTV mode ${modeKey}`);
  if (rgb.length !== mode.width * mode.height * 3) {
    throw new Error(`Image must be ${mode.width}x${mode.height} RGB`);
  }

  const s = new Synth(sampleRate, amplitude);

  // VIS header
  s.tone(1900, 300);
  s.tone(1200, 10);
  s.tone(1900, 300);
  s.tone(1200, 30); // start bit
  let ones = 0;
  for (let k = 0; k < 7; k++) {
    const bit = (vis >> k) & 1;
    if (bit) ones++;
    s.tone(bit ? 1100 : 1300, 30);
  }
  s.tone(ones % 2 === 1 ? 1100 : 1300, 30); // even parity
  s.tone(1200, 30); // stop bit

  if (mode.preambleMs > 0) s.tone(1200, mode.preambleMs);

  const pxMsCache = {};
  for (let y = 0; y < mode.height; y++) {
    for (const seg of mode.segments) {
      if (seg.type === 'tone') {
        s.tone(seg.freq, seg.ms);
      } else {
        const pxMs = pxMsCache[seg.ms] ?? (pxMsCache[seg.ms] = seg.ms / mode.width);
        for (let x = 0; x < mode.width; x++) {
          const level = rgb[(y * mode.width + x) * 3 + seg.channel];
          s.tone(levelToFreq(level), pxMs);
        }
      }
    }
  }
  return s.result();
}
