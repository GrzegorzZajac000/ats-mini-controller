// RTTY (Baudot FSK) test-signal generator: text -> continuous-phase FSK PCM.

import { charToItaCode, LTRS_SHIFT, FIGS_SHIFT } from '../../../src/decoders/baudot.js';

/**
 * Generate an RTTY transmission for the given text.
 * @param {string} text Text to send (unsupported characters are skipped)
 * @param {object} options Generator options
 * @param {number} options.sampleRate Sample rate in Hz
 * @param {number} [options.baud] Baud rate
 * @param {number} [options.shift] Shift in Hz
 * @param {number} [options.centerFreq] Center of the FSK pair in Hz
 * @param {boolean} [options.reverse] Swap mark/space tones
 * @param {number} [options.amplitude] Peak amplitude
 * @param {number} [options.leadMarkBits] Idle mark bits before the first character
 * @returns {Float32Array} PCM samples
 */
export function encodeRtty(text, {
  sampleRate, baud = 45.45, shift = 170, centerFreq = 1000,
  reverse = false, amplitude = 0.8, leadMarkBits = 20,
} = {}) {
  const lower = centerFreq - shift / 2;
  const upper = centerFreq + shift / 2;
  const markFreq = reverse ? upper : lower;
  const spaceFreq = reverse ? lower : upper;

  // Build the bit schedule: {bit: 0|1, bits: duration in bit periods}
  const schedule = [{ bit: 1, bits: leadMarkBits }];
  let figs = false;
  const pushCode = code => {
    schedule.push({ bit: 0, bits: 1 }); // start
    for (let b = 0; b < 5; b++) schedule.push({ bit: (code >> b) & 1, bits: 1 });
    schedule.push({ bit: 1, bits: 1.5 }); // stop
  };
  pushCode(LTRS_SHIFT); // establish letters case
  for (const ch of text.toUpperCase()) {
    if (ch === '\n') {
      // Real teleprinters need CR LF
      pushCode(0x08); // CR
      pushCode(0x02); // LF
      continue;
    }
    const m = charToItaCode(ch);
    if (!m) continue;
    if (m.figs !== figs) {
      pushCode(m.figs ? FIGS_SHIFT : LTRS_SHIFT);
      figs = m.figs;
    }
    pushCode(m.code);
  }
  schedule.push({ bit: 1, bits: 8 }); // trailing mark

  const bitSamples = sampleRate / baud;
  const totalBits = schedule.reduce((s, e) => s + e.bits, 0);
  const total = Math.ceil(totalBits * bitSamples) + 16;
  const out = new Float32Array(total);
  let phase = 0;
  let cursor = 0; // float sample position
  let idx = 0;
  for (const { bit, bits } of schedule) {
    const freq = bit ? markFreq : spaceFreq;
    const omega = (2 * Math.PI * freq) / sampleRate;
    const end = cursor + bits * bitSamples;
    while (idx < end && idx < total) {
      out[idx++] = amplitude * Math.sin(phase);
      phase += omega;
      if (phase > 2 * Math.PI) phase -= 2 * Math.PI;
    }
    cursor = end;
  }
  return out.subarray(0, idx).slice();
}
