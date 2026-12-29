// App code (not a port).
// Windowed FFT frames of a VFO's audio (textbook: block-average decimation,
// Hann window, zero-padding) for the decoders that read tones from the
// spectrum: aviationSelcal and twoTone.
import { FFT } from '../../dsp/fft.js';

/**
 * `onFrame(power, binHz, endMs)` every `hop` decimated samples, `power` being
 * |X|² of the last `win` samples for bins 0 … fftSize / 2 (reused: read it inside the call).
 */
export function createToneFrames({ rateHz, targetHz = 8000, win, hop, fftSize, onFrame }) {
  const m = Math.max(1, Math.round(rateHz / targetHz));
  const fs = rateHz / m;
  const fft = FFT.ofLength(fftSize);
  const size = fft.length;
  const binHz = fs / size;
  const hann = new Float32Array(win);
  for (let i = 0; i < win; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (win - 1));
  const ring = new Float32Array(win);
  const re = new Float32Array(size);
  const im = new Float32Array(size);
  const outR = new Float32Array(size);
  const outI = new Float32Array(size);
  const power = new Float32Array(size / 2 + 1);
  let at = 0;
  let filled = 0;
  let acc = 0;
  let count = 0;
  let sinceHop = 0;

  function frame(endMs) {
    for (let i = 0; i < win; i++) re[i] = ring[(at + i) % win] * hann[i];
    re.fill(0, win);
    im.fill(0);
    fft.transform(re, im, outR, outI);
    for (let k = 0; k <= size / 2; k++) power[k] = outR[k] * outR[k] + outI[k] * outI[k];
    onFrame(power, binHz, endMs);
  }

  return {
    rateHz,
    process(block, atMs) {
      const msPer = 1000 / rateHz;
      for (let i = 0; i < block.length; i++) {
        acc += block[i];
        if (++count < m) continue;
        ring[at] = acc / m;
        at = at + 1 === win ? 0 : at + 1;
        acc = 0;
        count = 0;
        if (filled < win) filled += 1;
        if (++sinceHop >= hop) {
          sinceHop = 0;
          if (filled === win) frame(atMs + (i + 1) * msPer);
        }
      }
    },
    reset() {
      ring.fill(0);
      at = filled = acc = count = sinceHop = 0;
    },
  };
}
