// Ported from williamyang98/DAB-Radio (MIT licence) src/ofdm/ofdm_demodulator.cpp, src/ofdm/ofdm_demodulator.h, src/ofdm/dsp/apply_pll.cpp, src/ofdm/dsp/complex_conj_mul_sum.cpp.
// Copyright (c) 2022 William Yang
// Modified by Grzegorz Zając for ATS Mini Controller (2026): C++ to JS, the single-threaded path only (no pipeline threads, no SIMD), mode I only; the app's FFT (src/sdr/dsp/fft.js) in place of the upstream's FFT library, its inverse scaled back to unnormalised; the PLL as a phase recurrence per symbol instead of a Chebyshev sine; the impulse peak weighted on its height above the mean (the dB values are not positive at this input scale); the fine offset not counter-adjusted on the first coarse estimate after a sync; the null-dip thresholds raised from 0.35 / 0.75 to 0.6 / 0.8 of the running average (with 0.35 a null under noise at 9 dB SNR no longer dips below it, and sync was lost there; noise alone sits 7σ above 0.6); own frame and ring buffers; soft bits as Int8Array with positive = coded bit 1 (fec/viterbi.js); the null symbol is not transformed (no TII).
// The method, by stage (ETSI EN 300 401 §14 for the signal):
// 1. frame sync: the L1 power of 100-sample blocks against its running
//    average finds the null symbol (below 0.6×, then back above 0.8×);
// 2. coarse frequency (whole and part carriers): the received PRS's
//    carrier-to-carrier phase steps, correlated across frequency with the
//    reference's (an IFFT, a conjugate product, an FFT), peak interpolated;
// 3. fine time: the PRS's impulse response (FFT, × conj(reference), IFFT)
//    peaks where the PRS starts; a peak less than 20 dB above the mean is a
//    lost sync;
// 4. the frame (PRS + 75 symbols + the next null) corrected by the PLL;
//    fine frequency from the guard intervals' phase (tail × conj(prefix)),
//    averaged over the frame, fed back with β 0.9;
// 5. per symbol: the guard removed, FFT, DQPSK against the previous symbol,
//    the 1536 carriers de-interleaved (mapper.js) and demapped: bit n on the
//    real part, bit n + 1536 on the imaginary part.

import { FFT } from '../../dsp/fft.js';
import { carrierMap } from './mapper.js';
import { MODE_I, prsReference } from './prs.js';

const CFG = Object.freeze({
  l1UpdateBeta: 0.95,
  l1Samples: 100,
  l1Decimate: 5,
  nullStart: 0.6,
  nullEnd: 0.8,
  fineFreqBeta: 0.9,
  maxCoarseNorm: 0.5,
  coarseSlowBeta: 0.1,
  impulseThresholdDb: 20,
  impulsePeakDistanceProbability: 0.15,
});

const SOFT_HIGH = 127;
const TWO_PI = 2 * Math.PI;

const STATE = Object.freeze({ FIND_NULL: 0, READ_NULL_PRS: 1, READ_SYMBOLS: 2 });

/**
 * A mode I OFDM demodulator at 2.048 MS/s.
 * `onFrame(soft, info)` gets each frame's 75 symbols as soft bits:
 * soft[l·3072 + n], l = 0..74 the symbol after the PRS, n < 1536 bit p_n,
 * n ≥ 1536 bit p_{n}; positive = 1. `soft` is reused (valid during the call).
 * @param {{ onFrame: (soft: Int8Array, info: object) => void }} options
 */
export function createOfdm({ onFrame } = {}) {
  const { fft: N, guard: CP, symbol: TS, nullLen: TNULL, symbols: SYMS, carriers: NC } = MODE_I;
  const frameLen = SYMS * TS + TNULL;
  const corrLen = TNULL + TS;
  const fft = new FFT(N);
  const map = carrierMap();

  // References (constructor of OFDM_Demod).
  const prs = prsReference();
  const prsConjRe = Float32Array.from(prs.re);
  const prsConjIm = Float32Array.from(prs.im, v => -v);
  const refTimeRe = new Float32Array(N);
  const refTimeIm = new Float32Array(N);
  {
    const rr = new Float32Array(N);
    const ri = new Float32Array(N);
    relativePhase(prs.re, prs.im, rr, ri);
    ifftUnscaled(rr, ri, refTimeRe, refTimeIm);
    for (let i = 0; i < N; i++) refTimeIm[i] = -refTimeIm[i];
  }

  // Buffers.
  const dipRe = new Float32Array(TNULL);
  const dipIm = new Float32Array(TNULL);
  let dipAt = 0;
  let dipLen = 0;
  const corrRe = new Float32Array(corrLen);
  const corrIm = new Float32Array(corrLen);
  let corrFill = 0;
  const frRe = new Float32Array(frameLen);
  const frIm = new Float32Array(frameLen);
  let frFill = 0;
  const aRe = new Float32Array(N);
  const aIm = new Float32Array(N);
  const bRe = new Float32Array(N);
  const bIm = new Float32Array(N);
  const mag = new Float32Array(N);
  let prevRe = new Float32Array(N);
  let prevIm = new Float32Array(N);
  let curRe = new Float32Array(N);
  let curIm = new Float32Array(N);
  // QPSK symbol n → its FFT bin (the interleaver and the carrier order in one table).
  const binOf = new Int32Array(NC);
  for (let n = 0; n < NC; n++) {
    const c = map[n];
    const k = c < NC / 2 ? c - NC / 2 : c - NC / 2 + 1;
    binOf[n] = (N + k) % N;
  }
  const soft = new Int8Array((SYMS - 1) * NC * 2);
  // Which of the 75 data symbols are demodulated (all by default); a skipped one reads 0 (no information).
  const wanted = new Uint8Array(SYMS - 1).fill(1);
  const softClean = new Uint8Array(SYMS - 1);

  let state = STATE.FIND_NULL;
  let l1Average = 0;
  let nullStartFound = false;
  let coarseFound = false;
  let coarse = 0;
  let fine = 0;
  let fineTimeOffset = 0;
  const stats = { frames: 0, syncLost: 0 };

  function fftInto(re, im, oRe, oIm) {
    fft.transform(re, im, oRe, oIm);
  }

  /** The unnormalised inverse (the upstream's scale; the impulse threshold is in dB of it). */
  function ifftUnscaled(re, im, oRe, oIm) {
    fft.inverse(re, im, oRe, oIm);
    for (let i = 0; i < N; i++) {
      oRe[i] *= N;
      oIm[i] *= N;
    }
  }

  /** conj(x[i]) · x[i + 1]; the last one 0. */
  function relativePhase(re, im, oRe, oIm) {
    for (let i = 0; i < N - 1; i++) {
      const r = re[i] * re[i + 1] + im[i] * im[i + 1];
      const q = re[i] * im[i + 1] - im[i] * re[i + 1];
      oRe[i] = r;
      oIm[i] = q;
    }
    oRe[N - 1] = 0;
    oIm[N - 1] = 0;
  }

  /** y = x · e^{j2π(dt0 + n·f)}, n from 0; in place over [from, from + len). */
  function applyPll(re, im, from, len, f, dt0) {
    const w = TWO_PI * f;
    const cs = Math.cos(w);
    const sn = Math.sin(w);
    let c = Math.cos(TWO_PI * dt0);
    let s = Math.sin(TWO_PI * dt0);
    for (let n = from; n < from + len; n++) {
      const r = re[n];
      const q = im[n];
      re[n] = r * c - q * s;
      im[n] = r * s + q * c;
      const c2 = c * cs - s * sn;
      s = c * sn + s * cs;
      c = c2;
    }
  }

  const l1Of = (re, im, from, len) => {
    let sum = 0;
    for (let n = from; n < from + len; n++) sum += Math.abs(re[n]) + Math.abs(im[n]);
    return sum / len;
  };

  function updateSignalAverage(re, im) {
    const n = re.length;
    const K = CFG.l1Samples;
    if (n < K) return;
    const M = n - K;
    const L = K * CFG.l1Decimate;
    for (let i = 0; i < M; i += L) {
      l1Average = CFG.l1UpdateBeta * l1Average + (1 - CFG.l1UpdateBeta) * l1Of(re, im, i, K);
    }
  }

  function updateFine(delta) {
    const wrap = 0.5 * (1 / N) * 1.01;
    fine = (fine + delta) % wrap;
  }

  function reset() {
    state = STATE.FIND_NULL;
    corrFill = 0;
    stats.syncLost += 1;
    coarseFound = false;
    coarse = 0;
    fine = 0;
    fineTimeOffset = 0;
  }

  function pushDip(re, im, from, len) {
    for (let n = from; n < from + len; n++) {
      dipRe[dipAt] = re[n];
      dipIm[dipAt] = im[n];
      dipAt = (dipAt + 1) % TNULL;
      if (dipLen < TNULL) dipLen += 1;
    }
  }

  // Clause 3.12.2 of the method: frame synchronisation by power.
  function findNullPowerDip(re, im, at) {
    const n = re.length - at;
    const K = CFG.l1Samples;
    const M = n - K;
    const startThresh = l1Average * CFG.nullStart;
    const endThresh = l1Average * CFG.nullEnd;
    let read = n;
    let endFound = false;
    for (let i = 0; i < M; i += K) {
      const l1 = l1Of(re, im, at + i, K);
      if (nullStartFound) {
        if (l1 > endThresh) {
          endFound = true;
          read = i + K;
          break;
        }
      } else if (l1 < startThresh) {
        nullStartFound = true;
      }
    }
    pushDip(re, im, at, read);
    if (!endFound) return read;
    // The ring's contents, oldest first, start the correlation buffer.
    const start = (dipAt - dipLen + TNULL) % TNULL;
    for (let i = 0; i < dipLen; i++) {
      const j = (start + i) % TNULL;
      corrRe[i] = dipRe[j];
      corrIm[i] = dipIm[j];
    }
    corrFill = dipLen;
    nullStartFound = false;
    dipLen = 0;
    dipAt = 0;
    state = STATE.READ_NULL_PRS;
    return read;
  }

  function readNullPrs(re, im, at) {
    const take = Math.min(corrLen - corrFill, re.length - at);
    corrRe.set(re.subarray(at, at + take), corrFill);
    corrIm.set(im.subarray(at, at + take), corrFill);
    corrFill += take;
    if (corrFill === corrLen) {
      runCoarseFreqSync();
      runFineTimeSync();
    }
    return take;
  }

  // Clause 3.13.2 of the method: the integral (and interpolated) frequency offset.
  function runCoarseFreqSync() {
    fftInto(corrRe.subarray(TNULL, TNULL + N), corrIm.subarray(TNULL, TNULL + N), aRe, aIm);
    relativePhase(aRe, aIm, aRe, aIm);
    ifftUnscaled(aRe, aIm, bRe, bIm);
    for (let i = 0; i < N; i++) {
      const r = bRe[i] * refTimeRe[i] - bIm[i] * refTimeIm[i];
      bIm[i] = bRe[i] * refTimeIm[i] + bIm[i] * refTimeRe[i];
      bRe[i] = r;
    }
    fftInto(bRe, bIm, aRe, aIm);
    const M = N / 2;
    for (let i = 0; i < N; i++) {
      const j = (i + M) % N;
      mag[i] = Math.hypot(aRe[j], aIm[j]);
    }
    let maxOff = Math.trunc(CFG.maxCoarseNorm * N);
    if (maxOff < 0) maxOff = 0;
    if (maxOff > M) maxOff = M;
    let maxIndex = -maxOff;
    let maxValue = mag[maxIndex + M];
    for (let i = -maxOff; i <= maxOff; i++) {
      const k = i + M;
      if (k === N) continue;
      if (mag[k] > maxValue) {
        maxValue = mag[k];
        maxIndex = i;
      }
    }
    const peak = index => {
      let i = Math.max(-maxOff, Math.min(maxOff, index));
      let k = i + M;
      if (k >= N) k = N - 1;
      return { index: k - M, magnitude: mag[k] };
    };
    const peaks = [peak(maxIndex - 1), peak(maxIndex), peak(maxIndex + 1)];
    const sum = peaks.reduce((s, p) => s + p.magnitude, 0);
    const lerp = sum > 0 ? peaks.reduce((s, p) => s + (p.index * p.magnitude) / sum, 0) : maxIndex;
    const predicted = -lerp / N;
    const error = predicted - coarse;
    const large = Math.abs(error) > 1.5 / N;
    const beta = large || !coarseFound ? 1 : CFG.coarseSlowBeta;
    const delta = beta * error;
    coarse += delta;
    // The counter-adjustment keeps coarse + fine steady near lock; on the
    // first estimate there is nothing to keep (fine is 0), and adjusting
    // would leave up to half a carrier of error on the first frame.
    if (coarseFound) updateFine(-delta);
    coarseFound = true;
  }

  // Clause 3.12.1 of the method: symbol timing from the PRS impulse response.
  function runFineTimeSync() {
    aRe.set(corrRe.subarray(TNULL, TNULL + N));
    aIm.set(corrIm.subarray(TNULL, TNULL + N));
    applyPll(aRe, aIm, 0, N, coarse + fine, 0);
    fftInto(aRe, aIm, bRe, bIm);
    for (let i = 0; i < N; i++) {
      const r = bRe[i] * prsConjRe[i] - bIm[i] * prsConjIm[i];
      bIm[i] = bRe[i] * prsConjIm[i] + bIm[i] * prsConjRe[i];
      bRe[i] = r;
    }
    ifftUnscaled(bRe, bIm, aRe, aIm);
    let avg = 0;
    for (let i = 0; i < N; i++) {
      mag[i] = 20 * Math.log10(Math.hypot(aRe[i], aIm[i]) + 1e-30);
      avg += mag[i];
    }
    avg /= N;
    const decay = 1 - CFG.impulsePeakDistanceProbability;
    let bestIndex = 0;
    let bestWeighted = -Infinity;
    for (let i = 0; i < N; i++) {
      const prob = 1 - (decay * Math.abs(CP - i)) / TS;
      const weighted = prob * (mag[i] - avg);
      if (weighted > bestWeighted) {
        bestWeighted = weighted;
        bestIndex = i;
      }
    }
    if (mag[bestIndex] - avg < CFG.impulseThresholdDb) {
      reset();
      return;
    }
    const offset = bestIndex - CP;
    const prsStart = TNULL + offset;
    const prsLen = TS - offset;
    frRe.set(corrRe.subarray(prsStart, prsStart + prsLen), 0);
    frIm.set(corrIm.subarray(prsStart, prsStart + prsLen), 0);
    frFill = prsLen;
    corrFill = 0;
    fineTimeOffset = offset;
    state = STATE.READ_SYMBOLS;
  }

  function readSymbols(re, im, at) {
    const take = Math.min(frameLen - frFill, re.length - at);
    frRe.set(re.subarray(at, at + take), frFill);
    frIm.set(im.subarray(at, at + take), frFill);
    frFill += take;
    if (frFill < frameLen) return take;
    // The null symbol at the end starts the next PRS correlation.
    corrRe.set(frRe.subarray(SYMS * TS, SYMS * TS + TNULL), 0);
    corrIm.set(frIm.subarray(SYMS * TS, SYMS * TS + TNULL), 0);
    corrFill = TNULL;
    demodulateFrame();
    state = STATE.READ_NULL_PRS;
    return take;
  }

  function demodulateFrame() {
    const f = coarse + fine;
    let phaseRe = 0;
    let phaseIm = 0;
    let totalError = 0;
    for (let l = 0; l < SYMS; l++) {
      const from = l * TS;
      applyPll(frRe, frIm, from, TS, f, from * f);
      // Clause 3.13.1: tail × conj(prefix) over the guard.
      phaseRe = 0;
      phaseIm = 0;
      for (let n = 0; n < CP; n++) {
        const xr = frRe[from + N + n];
        const xi = frIm[from + N + n];
        const yr = frRe[from + n];
        const yi = frIm[from + n];
        phaseRe += xr * yr + xi * yi;
        phaseIm += xi * yr - xr * yi;
      }
      totalError += Math.atan2(phaseIm, phaseRe);
    }
    const fineError = (1 / N) * (totalError / SYMS) / TWO_PI;
    updateFine(-CFG.fineFreqBeta * fineError);

    for (let l = 0; l < SYMS; l++) {
      // Symbol l is transformed when it, or the next one, is wanted (DQPSK reads two).
      const need = (l > 0 && wanted[l - 1]) || (l < SYMS - 1 && wanted[l]);
      if (!need) {
        if (l > 0 && softClean[l - 1] === 0) {
          soft.fill(0, (l - 1) * NC * 2, l * NC * 2);
          softClean[l - 1] = 1;
        }
        continue;
      }
      const from = l * TS + CP;
      fftInto(frRe.subarray(from, from + N), frIm.subarray(from, from + N), curRe, curIm);
      if (l > 0 && !wanted[l - 1]) {
        if (softClean[l - 1] === 0) {
          soft.fill(0, (l - 1) * NC * 2, l * NC * 2);
          softClean[l - 1] = 1;
        }
      } else if (l > 0) {
        softClean[l - 1] = 0;
        // DQPSK z_l · conj(z_{l−1}) of QPSK symbol n's carrier, then the demap:
        // y = ((1 − 2p_n) + j(1 − 2p_{n+K})) / √2, so bit 1 is a negative part.
        const base = (l - 1) * NC * 2;
        for (let n = 0; n < NC; n++) {
          const b = binOf[n];
          const vr = curRe[b] * prevRe[b] + curIm[b] * prevIm[b];
          const vi = curIm[b] * prevRe[b] - curRe[b] * prevIm[b];
          // Branch-free (the signs are coin flips): Math.abs and Math.max compile to plain instructions.
          const a = Math.max(Math.abs(vr), Math.abs(vi));
          if (a > 0) {
            const g = -SOFT_HIGH / a;
            soft[base + n] = vr * g;
            soft[base + n + NC] = vi * g;
          } else {
            soft[base + n] = 0;
            soft[base + n + NC] = 0;
          }
        }
      }
      const tr = prevRe;
      const ti = prevIm;
      prevRe = curRe;
      prevIm = curIm;
      curRe = tr;
      curIm = ti;
    }
    stats.frames += 1;
    onFrame?.(soft, { fineTimeOffset, freqOffsetNorm: coarse + fine });
  }

  return {
    /** Feeds complex samples at 2.048 MS/s. */
    process(re, im) {
      updateSignalAverage(re, im);
      let at = 0;
      while (at < re.length) {
        if (state === STATE.FIND_NULL) at += findNullPowerDip(re, im, at);
        else if (state === STATE.READ_NULL_PRS) at += readNullPrs(re, im, at);
        else at += readSymbols(re, im, at);
      }
    },
    /** Back to the null search (a retune, a seek). */
    reset() {
      state = STATE.FIND_NULL;
      corrFill = 0;
      frFill = 0;
      dipLen = 0;
      dipAt = 0;
      nullStartFound = false;
      coarseFound = false;
      coarse = 0;
      fine = 0;
      fineTimeOffset = 0;
      l1Average = 0;
    },
    /**
     * Demodulate only the data symbols in [from, to) (0 = the first after
     * the PRS) plus `extra` ranges; null = all. The FIC is symbols 0..2.
     * @param {Array<[number, number]> | null} ranges
     */
    setSymbols(ranges) {
      wanted.fill(ranges ? 0 : 1);
      for (const [from, to] of ranges ?? []) wanted.fill(1, Math.max(0, from), Math.min(SYMS - 1, to));
    },
    stats() {
      return { ...stats, locked: state === STATE.READ_SYMBOLS || (state === STATE.READ_NULL_PRS && stats.frames > 0), freqOffsetNorm: coarse + fine, fineTimeOffset };
    },
  };
}
