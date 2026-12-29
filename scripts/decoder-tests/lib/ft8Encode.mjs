// FT8 test-signal synthesizer: 79 tones -> continuous-phase 8-FSK PCM.
// (No GFSK pulse shaping — hard tone transitions with continuous phase are
// plenty for round-trip verification of our own decoder.)

import { FT8_SYMBOL_PERIOD, FT8_TONE_SPACING } from '../../../src/decoders/ft8/constants.js';

/**
 * Synthesize an FT8 transmission.
 * @param {Uint8Array} tones 79 tone indices (0-7)
 * @param {object} options Generator options
 * @param {number} options.sampleRate Sample rate in Hz
 * @param {number} [options.baseFreq] Frequency of tone 0 in Hz
 * @param {number} [options.amplitude] Peak amplitude
 * @returns {Float32Array} PCM samples (79 x 0.16 s)
 */
export function synthesizeFt8(tones, { sampleRate, baseFreq = 1000, amplitude = 0.5 } = {}) {
  const symbolSamples = Math.round(FT8_SYMBOL_PERIOD * sampleRate);
  const out = new Float32Array(symbolSamples * tones.length);
  let phase = 0;
  let idx = 0;
  for (const tone of tones) {
    const freq = baseFreq + tone * FT8_TONE_SPACING;
    const omega = (2 * Math.PI * freq) / sampleRate;
    for (let i = 0; i < symbolSamples; i++) {
      out[idx++] = amplitude * Math.sin(phase);
      phase += omega;
      if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    }
  }
  return out;
}
