// App code (not a port): the Radio section's audio-chain stages —
// spectral-subtraction noise reduction ("three profiles"), a pre-filter
// impulse blanker, a scan-and-place auto-notch, and the RBJ biquad helpers
// behind the high-pass and the manual notches. Every stage preallocates its
// scratch and allocates nothing in process().

import { FFT } from './fft.js';
import { IIRFilter } from './filters.js';
import { NR_PROFILE_PARAMS } from '../tuning.js';

// ---------------------------------------------------------------------------
// RBJ biquad coefficients (the public-domain RBJ cookbook formulae).
// ---------------------------------------------------------------------------

function rbjNormalize(b0, b1, b2, a0, a1, a2) {
  return {
    b: new Float32Array([b0 / a0, b1 / a0, b2 / a0]),
    a: new Float32Array([1, a1 / a0, a2 / a0]),
  };
}

/** Second-order high-pass, Q 0.707 (Butterworth). */
export function highpassCoeffs(cutoffHz, sampleRate) {
  const w = (2 * Math.PI * cutoffHz) / sampleRate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * 0.70710678);
  return rbjNormalize((1 + cos) / 2, -(1 + cos), (1 + cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
}

/** Second-order low-pass, Q 0.707 (Butterworth). */
export function lowpassCoeffs(cutoffHz, sampleRate) {
  const w = (2 * Math.PI * cutoffHz) / sampleRate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * 0.70710678);
  return rbjNormalize((1 - cos) / 2, 1 - cos, (1 - cos) / 2, 1 + alpha, -2 * cos, 1 - alpha);
}

/** Low shelf, S = 1 (the master Bass control). Gain dB, −12..+12. */
export function lowShelfCoeffs(freqHz, sampleRate, gainDb) {
  const A = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cos = Math.cos(w);
  const sin = Math.sin(w);
  const alpha = (sin / 2) * Math.sqrt(2);
  const rootA = Math.sqrt(A);
  return rbjNormalize(
    A * (A + 1 - (A - 1) * cos + 2 * rootA * alpha),
    2 * A * (A - 1 - (A + 1) * cos),
    A * (A + 1 - (A - 1) * cos - 2 * rootA * alpha),
    A + 1 + (A - 1) * cos + 2 * rootA * alpha,
    -2 * (A - 1 + (A + 1) * cos),
    A + 1 + (A - 1) * cos - 2 * rootA * alpha,
  );
}

/** High shelf, S = 1 (the master Treble control). Gain dB, −12..+12. */
export function highShelfCoeffs(freqHz, sampleRate, gainDb) {
  const A = Math.pow(10, gainDb / 40);
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cos = Math.cos(w);
  const sin = Math.sin(w);
  const alpha = (sin / 2) * Math.sqrt(2);
  const rootA = Math.sqrt(A);
  return rbjNormalize(
    A * (A + 1 + (A - 1) * cos + 2 * rootA * alpha),
    -2 * A * (A - 1 + (A + 1) * cos),
    A * (A + 1 + (A - 1) * cos - 2 * rootA * alpha),
    A + 1 - (A - 1) * cos + 2 * rootA * alpha,
    2 * (A - 1 - (A + 1) * cos),
    A + 1 - (A - 1) * cos - 2 * rootA * alpha,
  );
}

/** Second-order notch, Q 10 (narrow enough for carriers, wide enough to hold). */
export function notchCoeffs(freqHz, sampleRate, q = 10) {
  const w = (2 * Math.PI * freqHz) / sampleRate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  return rbjNormalize(1, -2 * cos, 1, 1 + alpha, -2 * cos, 1 - alpha);
}

// ---------------------------------------------------------------------------
// Spectral-subtraction noise reduction ("three profiles").
// ---------------------------------------------------------------------------

const NR_FRAME = 512;
const NR_HOP = 256;
// Worst-case audio block into process(): a full USB transfer's worth of
// 48 kHz mono plus one frame of history, rounded up.
const NR_ACCUM_CAP = 8704 + NR_FRAME;

function hann(i, n) {
  return 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
}

/**
 * STFT noise reduction: 512-point Hann frames at 50% overlap (constant
 * overlap-add), VAD-gated per-bin noise tracking, gain-limited spectral
 * subtraction. The first ~50 ms after a reset are assumed noise (the
 * standard bootstrap: enabling NR mid-carrier briefly treats it as noise).
 * The profile only changes the over-subtraction factor and the spectral
 * floor — the "three profiles" share one engine.
 */
export class SpectralSubtractNR {
  constructor(profile = 'normal') {
    this.fft = FFT.ofLength(NR_FRAME);
    this.window = new Float32Array(NR_FRAME);
    for (let i = 0; i < NR_FRAME; i++) this.window[i] = hann(i, NR_FRAME);
    this.noise = new Float32Array(NR_FRAME / 2 + 1);
    // VAD gate: the noise estimate only learns frames judged noise-like
    // (frame energy near the tracked noise energy); speech frames freeze
    // it, or the estimate climbs into the formants and eats the voice.
    this.noiseFrame = 0;
    this.learnLeft = 0;
    this.accum = new Float32Array(NR_ACCUM_CAP);
    this.accumLen = 0;
    this.outQueue = new Float32Array(NR_ACCUM_CAP);
    this.outLen = 0;
    this.frameReal = new Float32Array(NR_FRAME);
    this.frameImag = new Float32Array(NR_FRAME);
    this.specReal = new Float32Array(NR_FRAME);
    this.specImag = new Float32Array(NR_FRAME);
    // Second half of the previous frame's resynthesis: added under the next
    // frame's first half (overlap-add).
    this.ola = new Float32Array(NR_HOP);
    this.setProfile(profile);
    this.reset();
  }

  setProfile(profile) {
    const params = NR_PROFILE_PARAMS[profile] ?? NR_PROFILE_PARAMS.normal;
    this.subtract = params.subtract;
    this.floor = params.floor;
  }

  reset() {
    this.noise.fill(0.001);
    this.noiseFrame = 0;
    // First frames are assumed noise (the classic 100 ms bootstrap).
    this.learnLeft = 8;
    this.accumLen = 0;
    this.outLen = 0;
    this.frameReal.fill(0);
    this.frameImag.fill(0);
    this.specReal.fill(0);
    this.specImag.fill(0);
    this.ola.fill(0);
  }

  /** Same-length in/out (the first frame comes out as zeros: OLA latency). */
  process(input, output) {
    if (this.accumLen + input.length > this.accum.length) {
      // Steady state never grows (blocks are bounded); a pathological block
      // drops history instead of reallocating mid-stream.
      this.accumLen = 0;
      this.outLen = 0;
    }
    this.accum.set(input, this.accumLen);
    this.accumLen += input.length;
    while (this.accumLen >= NR_FRAME) {
      this.processFrame(this.accum);
      this.accum.copyWithin(0, NR_HOP, this.accumLen);
      this.accumLen -= NR_HOP;
    }
    const take = Math.min(input.length, this.outLen);
    output.set(this.outQueue.subarray(0, take), 0);
    if (take < input.length) output.fill(0, take);
    this.outQueue.copyWithin(0, take, this.outLen);
    this.outLen -= take;
    return output;
  }

  processFrame(samples) {
    const { frameReal, frameImag, specReal, specImag, window, noise } = this;
    for (let i = 0; i < NR_FRAME; i++) {
      frameReal[i] = samples[i] * window[i];
      frameImag[i] = 0;
    }
    this.fft.transform(frameReal, frameImag, specReal, specImag);
    const half = NR_FRAME / 2;
    let frameEnergy = 0;
    for (let k = 0; k <= half; k++) {
      frameEnergy += specReal[k] * specReal[k] + specImag[k] * specImag[k];
    }
    frameEnergy /= half + 1;
    let adapt;
    if (this.learnLeft > 0) {
      this.learnLeft -= 1;
      adapt = 0.3;
      this.noiseFrame = frameEnergy;
    } else if (frameEnergy < 3 * this.noiseFrame) {
      adapt = 0.1;
      this.noiseFrame += 0.1 * (frameEnergy - this.noiseFrame);
    } else {
      // Speech-like frame (voice runs 10–100× the noise energy): freeze
      // the estimate. A 0.0001 creep follows genuinely rising noise during
      // pauses without ever reaching a tone.
      adapt = 0.0001;
      this.noiseFrame += 0.001 * (frameEnergy - this.noiseFrame);
    }
    for (let k = 0; k <= half; k++) {
      const re = specReal[k];
      const im = specImag[k];
      const mag = Math.sqrt(re * re + im * im);
      noise[k] += adapt * (mag - noise[k]);
      const clean = Math.max(mag - this.subtract * noise[k], this.floor * mag);
      const gain = mag > 1e-9 ? clean / mag : 0;
      specReal[k] = re * gain;
      specImag[k] = im * gain;
      if (k > 0 && k < half) {
        // Real-signal symmetry, or the inverse returns complex garbage.
        specReal[NR_FRAME - k] = re * gain;
        specImag[NR_FRAME - k] = -im * gain;
      }
    }
    this.fft.inverse(specReal, specImag, frameReal, frameImag);
    // Hann at 50% overlap sums to 1: plain overlap-add, no synthesis window.
    if (this.outLen + NR_HOP > this.outQueue.length) {
      // Pathological block sizes only (steady state drains every call):
      // drop the oldest hop instead of reallocating mid-stream.
      this.outQueue.copyWithin(0, NR_HOP, this.outLen);
      this.outLen -= NR_HOP;
    }
    for (let i = 0; i < NR_HOP; i++) {
      this.outQueue[this.outLen + i] = this.ola[i] + frameReal[i];
      this.ola[i] = frameReal[NR_HOP + i];
    }
    this.outLen += NR_HOP;
  }
}

// ---------------------------------------------------------------------------
// Impulse blanker ("Cuts impulse noise before the filter").
// ---------------------------------------------------------------------------

// A sample over this multiple of the running peak is an impulse, not signal.
const BLANKER_RATIO = 3;
// Samples held at the last good value after each impulse (covers the
// ringing around it at 2.4 MHz).
const BLANKER_HANG = 16;

/**
 * Pre-filter impulse blanker on the shifted IQ: an adaptive peak follower
 * (instant attack, ~4 ms release at 2.4 MHz) sets the threshold, and samples above
 * 3× the peak hold the last good value. Runs before the channel decimator,
 * so the impulse never splatters through the filter skirts.
 */
export class ImpulseBlanker {
  constructor() {
    this.reset();
  }

  reset() {
    this.peak = 1e-3;
    this.primed = false;
    this.hang = 0;
    this.lastI = 0;
    this.lastQ = 0;
  }

  /** In place: I and Q blank together (an impulse hits both branches). */
  process(I, Q) {
    let { peak, hang, lastI, lastQ } = this;
    if (!this.primed) {
      // Prime the follower from the first block: starting at 1e-3 with the
      // hang-freeze below would deadlock (frozen because low, low because
      // frozen) and hold the first blocks at zero. The prime is 3× the mean
      // magnitude, not the max — a max would let one impulse in the priming
      // block deafen the blanker until the peak decays back past it.
      let mean = 0;
      for (let n = 0; n < I.length; n++) {
        mean += Math.max(Math.abs(I[n]), Math.abs(Q[n]));
      }
      peak = Math.max(peak, (3 * mean) / Math.max(1, I.length));
      this.primed = true;
    }
    for (let n = 0; n < I.length; n++) {
      const mag = Math.max(Math.abs(I[n]), Math.abs(Q[n]));
      if (mag > peak * BLANKER_RATIO) {
        hang = BLANKER_HANG;
      }
      if (hang > 0) {
        hang -= 1;
        I[n] = lastI;
        Q[n] = lastQ;
        // The peak follower freezes through the hang: an impulse must not
        // raise the threshold that is supposed to catch the next one.
        peak *= 0.9999;
      } else {
        lastI = I[n];
        lastQ = Q[n];
        peak = Math.max(mag, peak * 0.9999);
      }
    }
    this.peak = peak;
    this.hang = hang;
    this.lastI = lastI;
    this.lastQ = lastQ;
  }
}

// ---------------------------------------------------------------------------
// Auto-notch ("Removes steady carriers inside the passband").
// ---------------------------------------------------------------------------

const NOTCH_SCAN = 4096;
const NOTCH_MAX = 2;
// Scan band, Hz: carriers that whistle in voice audio.
const NOTCH_LO_HZ = 300;
const NOTCH_HI_HZ = 3400;
// A peak must clear the band median by this power ratio to earn a notch.
const NOTCH_PEAK_RATIO = 25;
// ...and beat the power at an occupied notch by this to steal it (no
// dithering between two carriers of similar strength).
const NOTCH_STEAL_RATIO = 2;

/**
 * Scan-and-place auto-notch: every 4096 audio samples the smoothed spectrum
 * is scanned for up to two steady carriers, each removed with a Q-10 biquad.
 * Retunes land directly on the biquad coefficients (a narrow notch's state
 * transient is a tick at worst, and moves are hysteresis-gated).
 */
export class AutoNotch {
  constructor(sampleRate) {
    this.sampleRate = sampleRate;
    this.fft = FFT.ofLength(NOTCH_SCAN);
    this.scan = new Float32Array(NOTCH_SCAN);
    this.scanLen = 0;
    this.smooth = new Float32Array(NOTCH_SCAN / 2 + 1);
    this.smoothInit = false;
    this.scanReal = new Float32Array(NOTCH_SCAN);
    this.scanImag = new Float32Array(NOTCH_SCAN);
    this.notches = [];
    for (let i = 0; i < NOTCH_MAX; i++) {
      const { b, a } = notchCoeffs(1000, sampleRate);
      const filter = new IIRFilter(b, a);
      this.notches.push({ freqHz: 0, power: 0, filter });
    }
  }

  setSampleRate(sampleRate) {
    if (sampleRate === this.sampleRate) return;
    this.sampleRate = sampleRate;
    for (const notch of this.notches) {
      if (notch.freqHz > 0) this.place(notch, notch.freqHz);
    }
  }

  reset() {
    this.scanLen = 0;
    this.smoothInit = false;
    for (const notch of this.notches) {
      notch.freqHz = 0;
      notch.power = 0;
      notch.filter.reset();
    }
  }

  /** Frequencies currently notched, Hz (for the spectrum markers). */
  getFrequencies() {
    return this.notches.filter(n => n.freqHz > 0).map(n => n.freqHz);
  }

  process(input, output) {
    const active = this.notches.filter(n => n.freqHz > 0);
    if (active.length === 0) {
      if (input !== output) output.set(input);
    } else if (active.length === 1) {
      active[0].filter.processBlock(input, output);
    } else {
      active[0].filter.processBlock(input, output);
      // IIRFilter.processBlock is not in-place safe across the same buffer
      // (history shifts per sample read the already-written value), so the
      // second notch needs its own pass over a copy.
      if (AutoNotch.shared.length < input.length) {
        AutoNotch.shared = new Float32Array(input.length);
      }
      AutoNotch.shared.set(output.subarray(0, input.length));
      active[1].filter.processBlock(AutoNotch.shared.subarray(0, input.length), output);
    }
    this.accumulate(input);
  }

  accumulate(input) {
    let offset = 0;
    while (offset < input.length) {
      const take = Math.min(input.length - offset, NOTCH_SCAN - this.scanLen);
      this.scan.set(input.subarray(offset, offset + take), this.scanLen);
      this.scanLen += take;
      offset += take;
      if (this.scanLen >= NOTCH_SCAN) {
        this.scanLen = 0;
        this.rescan();
      }
    }
  }

  rescan() {
    const n = NOTCH_SCAN;
    this.scanImag.fill(0);
    this.fft.transform(this.scan, this.scanImag, this.scanReal, this.scanImag);
    const half = n / 2;
    const alpha = this.smoothInit ? 0.3 : 1;
    this.smoothInit = true;
    for (let k = 0; k <= half; k++) {
      const re = this.scanReal[k];
      const im = this.scanImag[k];
      const power = re * re + im * im;
      this.smooth[k] += alpha * (power - this.smooth[k]);
    }
    const binHz = this.sampleRate / n;
    const loBin = Math.max(1, Math.floor(NOTCH_LO_HZ / binHz));
    const hiBin = Math.min(half - 1, Math.ceil(NOTCH_HI_HZ / binHz));
    let median = 0;
    for (let k = loBin; k <= hiBin; k++) median += this.smooth[k];
    median /= Math.max(1, hiBin - loBin + 1);
    const floor = Math.max(median * NOTCH_PEAK_RATIO, 1e-10);
    const peaks = [];
    for (let k = loBin + 1; k < hiBin; k++) {
      const p = this.smooth[k];
      if (p > floor && p >= this.smooth[k - 1] && p >= this.smooth[k + 1]) {
        // Parabolic interpolation for the fractional-bin peak.
        const a = this.smooth[k - 1];
        const b = this.smooth[k + 1];
        const denom = a - 2 * p + b;
        const delta = denom !== 0 ? (0.5 * (a - b)) / denom : 0;
        peaks.push({ freqHz: (k + Math.max(-0.5, Math.min(0.5, delta))) * binHz, power: p });
      }
    }
    peaks.sort((x, y) => y.power - x.power);
    for (let i = 0; i < NOTCH_MAX; i++) {
      const notch = this.notches[i];
      const peak = peaks[i];
      if (!peak) {
        if (notch.freqHz > 0 && notch.power < floor) {
          notch.freqHz = 0;
          notch.power = 0;
          notch.filter.reset();
        }
        continue;
      }
      if (notch.freqHz === 0 || Math.abs(peak.freqHz - notch.freqHz) < binHz) {
        this.place(notch, peak.freqHz);
        notch.power = peak.power;
      } else if (peak.power > notch.power * NOTCH_STEAL_RATIO) {
        this.place(notch, peak.freqHz);
        notch.power = peak.power;
      } else {
        // The old carrier faded but nothing earned the slot: re-probe the
        // current notch frequency instead of holding a stale power.
        const k = Math.round(notch.freqHz / binHz);
        notch.power = this.smooth[Math.max(loBin, Math.min(hiBin, k))] ?? 0;
        if (notch.power < floor) {
          notch.freqHz = 0;
          notch.filter.reset();
        }
      }
    }
  }

  place(notch, freqHz) {
    notch.freqHz = freqHz;
    const { b, a } = notchCoeffs(freqHz, this.sampleRate);
    notch.filter.b.set(b);
    notch.filter.a.set(a);
  }
}

// Scratch for the cascaded second notch (blocks are bounded; regrown only
// past the largest block yet seen).
AutoNotch.shared = new Float32Array(8192);
