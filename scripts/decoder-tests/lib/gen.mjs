// Shared synthetic-signal helpers for the decoder test harness.

/**
 * Deterministic PRNG (mulberry32) so noise tests are reproducible.
 * @param {number} seed Seed value
 * @returns {() => number} Uniform [0,1) generator
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Gaussian noise sample factory (Box-Muller) over a uniform PRNG.
 * @param {() => number} rng Uniform generator
 * @returns {() => number} Standard normal generator
 */
export function gaussian(rng) {
  let spare = null;
  return function () {
    if (spare !== null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    let v = 0;
    while (u === 0) u = rng();
    v = rng();
    const mag = Math.sqrt(-2 * Math.log(u));
    spare = mag * Math.sin(2 * Math.PI * v);
    return mag * Math.cos(2 * Math.PI * v);
  };
}

/**
 * Add white Gaussian noise at a given SNR.
 * SNR is defined against the RMS of the input buffer as a whole (full
 * audio bandwidth, i.e. sampleRate/2 noise bandwidth) — harsher than the
 * 2.5 kHz-referenced SNR figures used by WSJT-X, so don't compare directly.
 * @param {Float32Array} samples Input signal (modified copy is returned)
 * @param {number} snrDb Signal-to-noise ratio in dB
 * @param {number} [seed] PRNG seed
 * @returns {Float32Array} New buffer with noise added
 */
export function addNoise(samples, snrDb, seed = 1234) {
  let power = 0;
  for (let i = 0; i < samples.length; i++) power += samples[i] * samples[i];
  power /= samples.length;
  const noisePower = power / Math.pow(10, snrDb / 10);
  const sigma = Math.sqrt(noisePower);
  const gauss = gaussian(mulberry32(seed));
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    out[i] = samples[i] + sigma * gauss();
  }
  return out;
}

/**
 * Append seconds of silence.
 * @param {Float32Array} samples Input signal
 * @param {number} sampleRate Sample rate in Hz
 * @param {number} before Seconds of silence to prepend
 * @param {number} after Seconds of silence to append
 * @returns {Float32Array} Padded buffer
 */
export function pad(samples, sampleRate, before, after) {
  const nb = Math.round(before * sampleRate);
  const na = Math.round(after * sampleRate);
  const out = new Float32Array(nb + samples.length + na);
  out.set(samples, nb);
  return out;
}

/**
 * Normalize a buffer to a peak amplitude.
 * @param {Float32Array} samples Input signal (modified in place)
 * @param {number} [peak] Target peak
 * @returns {Float32Array} The same buffer
 */
export function normalize(samples, peak = 0.9) {
  let max = 0;
  for (let i = 0; i < samples.length; i++) max = Math.max(max, Math.abs(samples[i]));
  if (max > 0) {
    const g = peak / max;
    for (let i = 0; i < samples.length; i++) samples[i] *= g;
  }
  return samples;
}
