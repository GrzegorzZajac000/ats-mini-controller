// Pure-DSP helpers shared by the digital-mode decoders.
//
// ZERO browser dependencies — every function here takes plain numbers /
// Float32Arrays and runs unchanged in Node (used by scripts/decoder-tests)
// and in the browser (fed from an AudioWorklet). Keep it that way.

/**
 * Goertzel power of a single frequency over a sample window.
 * @param {Float32Array} samples Input PCM
 * @param {number} start Window start index
 * @param {number} length Window length in samples
 * @param {number} freq Probe frequency in Hz
 * @param {number} sampleRate Sample rate in Hz
 * @returns {number} Power (arbitrary linear units, comparable across calls with the same length)
 */
export function goertzelPower(samples, start, length, freq, sampleRate) {
  const w = (2 * Math.PI * freq) / sampleRate;
  const coeff = 2 * Math.cos(w);
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  const end = Math.min(start + length, samples.length);
  for (let i = start; i < end; i++) {
    s0 = samples[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/**
 * In-place iterative radix-2 complex FFT.
 * @param {Float32Array} re Real parts (length must be a power of two)
 * @param {Float32Array} im Imaginary parts (same length)
 */
export function fftComplex(re, im) {
  const n = re.length;
  // Bit reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k++) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const vRe = re[i + k + half] * curRe - im[i + k + half] * curIm;
        const vIm = re[i + k + half] * curIm + im[i + k + half] * curRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[i + k + half] = uRe - vRe;
        im[i + k + half] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

/**
 * Hann window of a given length (cached per length).
 * @param {number} length Window length in samples
 * @returns {Float32Array} Window coefficients
 */
const hannCache = new Map();
export function hannWindow(length) {
  let w = hannCache.get(length);
  if (!w) {
    w = new Float32Array(length);
    for (let i = 0; i < length; i++) {
      w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (length - 1)));
    }
    hannCache.set(length, w);
  }
  return w;
}

/**
 * Linear-interpolation resampler (adequate for narrowband FSK work where
 * the signal of interest sits far below the input Nyquist).
 * @param {Float32Array} input Input PCM
 * @param {number} inRate Input sample rate in Hz
 * @param {number} outRate Output sample rate in Hz
 * @returns {Float32Array} Resampled PCM
 */
export function resampleLinear(input, inRate, outRate) {
  if (inRate === outRate) return input;
  const outLength = Math.floor((input.length * outRate) / inRate);
  const out = new Float32Array(outLength);
  const step = inRate / outRate;
  for (let i = 0; i < outLength; i++) {
    const pos = i * step;
    const i0 = Math.floor(pos);
    const i1 = Math.min(i0 + 1, input.length - 1);
    const frac = pos - i0;
    out[i] = input[i0] * (1 - frac) + input[i1] * frac;
  }
  return out;
}

/**
 * RMS of a sample window.
 * @param {Float32Array} samples Input PCM
 * @param {number} [start] Window start index
 * @param {number} [end] Window end index (exclusive)
 * @returns {number} Root mean square value
 */
export function rms(samples, start = 0, end = samples.length) {
  let sum = 0;
  for (let i = start; i < end; i++) sum += samples[i] * samples[i];
  const n = end - start;
  return n > 0 ? Math.sqrt(sum / n) : 0;
}

/**
 * Streaming FM discriminator: mixes the input down around centerFreq,
 * low-passes I/Q with a cascade of one-pole filters, and derives the
 * instantaneous frequency from the phase difference of consecutive
 * complex samples. Used by the SSTV decoder.
 */
export class FmDemodulator {
  /**
   * @param {number} sampleRate Input sample rate in Hz
   * @param {number} centerFreq Mixer frequency in Hz (middle of the band of interest)
   * @param {number} cutoff One-pole low-pass cutoff in Hz applied to I/Q
   */
  constructor(sampleRate, centerFreq, cutoff = 800) {
    this.sampleRate = sampleRate;
    this.centerFreq = centerFreq;
    this.phase = 0;
    this.phaseStep = (2 * Math.PI * centerFreq) / sampleRate;
    const rc = 1 / (2 * Math.PI * cutoff);
    const dt = 1 / sampleRate;
    this.alpha = dt / (rc + dt);
    // Two cascaded one-pole stages per rail for a steeper skirt.
    this.i1 = 0; this.q1 = 0; this.i2 = 0; this.q2 = 0;
    this.prevI = 0;
    this.prevQ = 0;
  }

  /**
   * Demodulate a block of PCM into instantaneous frequencies.
   * @param {Float32Array} samples Input PCM block
   * @param {Float32Array} outFreq Output buffer (same length) of Hz values
   * @param {Float32Array} [outMag] Optional output buffer of envelope magnitudes
   */
  process(samples, outFreq, outMag) {
    const a = this.alpha;
    for (let n = 0; n < samples.length; n++) {
      const s = samples[n];
      const i0 = s * Math.cos(this.phase);
      const q0 = -s * Math.sin(this.phase);
      this.phase += this.phaseStep;
      if (this.phase > 2 * Math.PI) this.phase -= 2 * Math.PI;
      this.i1 += a * (i0 - this.i1);
      this.q1 += a * (q0 - this.q1);
      this.i2 += a * (this.i1 - this.i2);
      this.q2 += a * (this.q1 - this.q2);
      const i = this.i2;
      const q = this.q2;
      // Phase difference vs previous sample via conjugate product
      const dRe = i * this.prevI + q * this.prevQ;
      const dIm = q * this.prevI - i * this.prevQ;
      const dPhase = Math.atan2(dIm, dRe);
      outFreq[n] = this.centerFreq + (dPhase * this.sampleRate) / (2 * Math.PI);
      if (outMag) outMag[n] = Math.sqrt(i * i + q * q);
      this.prevI = i;
      this.prevQ = q;
    }
  }
}
