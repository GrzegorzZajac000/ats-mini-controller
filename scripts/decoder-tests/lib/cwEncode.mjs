// CW (Morse) test-signal generator: text -> keyed sine PCM.

import { CHAR_TO_MORSE } from '../../../src/decoders/morse.js';

/**
 * Generate a keyed CW tone for the given text.
 * @param {string} text Text to send (unsupported characters are skipped)
 * @param {object} options Generator options
 * @param {number} options.sampleRate Sample rate in Hz
 * @param {number} [options.wpm] Speed in words per minute (PARIS)
 * @param {number} [options.pitch] Tone pitch in Hz
 * @param {number} [options.amplitude] Peak amplitude
 * @param {number} [options.riseMs] Raised-cosine key envelope rise/fall time
 * @returns {Float32Array} PCM samples
 */
export function encodeCw(text, { sampleRate, wpm = 20, pitch = 700, amplitude = 0.8, riseMs = 5 } = {}) {
  const unit = 1.2 / wpm; // seconds per dit
  // Build the on/off schedule in units
  const segments = []; // { on: boolean, units: number }
  const words = text.toUpperCase().trim().split(/\s+/);
  words.forEach((word, wi) => {
    if (wi > 0) segments.push({ on: false, units: 7 });
    [...word].forEach((ch, ci) => {
      const code = CHAR_TO_MORSE[ch];
      if (!code) return;
      if (ci > 0) segments.push({ on: false, units: 3 });
      [...code].forEach((el, ei) => {
        if (ei > 0) segments.push({ on: false, units: 1 });
        segments.push({ on: true, units: el === '-' ? 3 : 1 });
      });
    });
  });

  const totalUnits = segments.reduce((sum, s) => sum + s.units, 0);
  const total = Math.ceil(totalUnits * unit * sampleRate) + sampleRate;
  const out = new Float32Array(total);
  const riseSamples = Math.round((riseMs / 1000) * sampleRate);
  const omega = (2 * Math.PI * pitch) / sampleRate;

  let t = 0; // sample cursor
  let phase = 0;
  let length = 0;
  for (const seg of segments) {
    const n = Math.round(seg.units * unit * sampleRate);
    if (seg.on) {
      for (let i = 0; i < n; i++) {
        let env = 1;
        if (i < riseSamples) env = 0.5 * (1 - Math.cos((Math.PI * i) / riseSamples));
        else if (i > n - riseSamples) env = 0.5 * (1 - Math.cos((Math.PI * (n - i)) / riseSamples));
        out[t + i] = amplitude * env * Math.sin(phase);
        phase += omega;
      }
    } else {
      phase = 0;
    }
    t += n;
    length = t;
  }
  return out.subarray(0, length).slice();
}
