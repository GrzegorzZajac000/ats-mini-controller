// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// One slot's decode (non-coherent M-FSK detection as in
// Proakis, "Digital Communications", ch. 4): a slot of complex baseband at
// WSPR_FS (375 Hz, 256 samples a symbol, centred on the decoder's audio
// centre) → a spectrogram of 256-sample FFTs zero-padded to 512 (a grid of
// half a tone spacing) at quarter-symbol steps → candidates from the average
// spectrum → the sync search over start, frequency and drift → soft data
// bits → Fano → the type-1 checks. Parameters are engineering choices.
import { FFT } from '../../dsp/fft.js';
import { WSPR_ORDER, WSPR_SYMBOLS, WSPR_SYNC, WSPR_START_S, WSPR_TONE_HZ } from './constants.js';
import { channelSymbols, fanoDecode, unpackMessage } from './fano.js';

export const WSPR_FS = 375;
const SYM = 256;
const NFFT = 512;
const STEP = 64; // a quarter symbol
const BIN_HZ = WSPR_FS / NFFT; // half the tone spacing
/** The search window (audio offset from the centre, Hz). */
export const WSPR_SEARCH_HZ = 140;
/** Candidates: the 4-tone sum over 4 × the median, minus 1, at least this; at most CAND_MAX of them. */
export const CAND_MIN = 0.15;
export const CAND_MAX = 30;
/** Start −2 … +3 s around the nominal +1 s; drift −2 … +2 Hz in 0.5 Hz steps. */
const DT_RANGE_S = [-2, 3];
const DRIFTS_HZ = [0, -0.5, 0.5, -1, 1, -1.5, 1.5, -2, 2];
/** A decode whose soft data bits disagree with it on more than this share of symbols is noise. */
export const MAX_BIT_ERRORS = 0.25;

const ln2 = Math.LN2;

/** The power spectrogram: P[frame × NFFT + idx], idx = 0 … 511 for −187.5 … +186.8 Hz. */
function spectrogram(re, im, length) {
  const frames = Math.max(0, Math.floor((length - SYM) / STEP) + 1);
  const P = new Float32Array(frames * NFFT);
  const fft = FFT.ofLength(NFFT);
  const ri = new Float32Array(NFFT);
  const ii = new Float32Array(NFFT);
  const ro = new Float32Array(NFFT);
  const io = new Float32Array(NFFT);
  for (let f = 0; f < frames; f++) {
    const at = f * STEP;
    ri.fill(0);
    ii.fill(0);
    for (let k = 0; k < SYM; k++) {
      ri[k] = re[at + k];
      ii[k] = im[at + k];
    }
    fft.transform(ri, ii, ro, io);
    const base = f * NFFT;
    for (let b = 0; b < NFFT; b++) {
      const idx = (b + NFFT / 2) % NFFT;
      P[base + idx] = ro[b] * ro[b] + io[b] * io[b];
    }
  }
  return { P, frames };
}

const median = arr => {
  const s = Float64Array.from(arr).sort();
  return s.length ? s[s.length >> 1] : 0;
};

/**
 * @param {Float32Array} re  @param {Float32Array} im  the slot from its start (even minute), WSPR_FS
 * @param {{ length?: number, delayS?: number }} [options] valid samples; the front end's delay
 * @returns {Array<{ call: string, grid: string, dBm: number, audioHz: number, dtS: number, driftHz: number, snrDb: number, errors: number }>}
 */
export function decodeWsprSlot(re, im, { length = re.length, delayS = 0 } = {}) {
  const { P, frames } = spectrogram(re, im, length);
  if (frames < 4 * WSPR_SYMBOLS * 0.6) return [];
  const lo = NFFT / 2 - Math.ceil(WSPR_SEARCH_HZ / BIN_HZ);
  const hi = NFFT / 2 + Math.ceil(WSPR_SEARCH_HZ / BIN_HZ);
  const avg = new Float64Array(NFFT);
  for (let f = 0; f < frames; f++) for (let k = lo - 8; k <= hi + 8; k++) avg[k] += P[f * NFFT + k];
  for (let k = 0; k < NFFT; k++) avg[k] /= frames;
  const noise = median(avg.subarray(lo, hi + 1)) / ln2; // the mean of exponential noise powers
  if (!(noise > 0)) return [];
  // Candidates: tone 0 at idx, tones at +2, +4, +6 half-bins.
  const score = new Float64Array(NFFT);
  for (let k = lo; k <= hi - 6; k++) score[k] = (avg[k] + avg[k + 2] + avg[k + 4] + avg[k + 6]) / (4 * noise) - 1;
  const cands = [];
  for (let k = lo; k <= hi - 6; k++) {
    if (score[k] < CAND_MIN) continue;
    let peak = true;
    for (let j = -3; j <= 3 && peak; j++) if (j && score[k + j] > score[k]) peak = false;
    if (peak) cands.push(k);
  }
  cands.sort((a, b) => score[b] - score[a]);
  cands.length = Math.min(cands.length, CAND_MAX);

  const symFrames = SYM / STEP;
  const sMin = Math.floor(((WSPR_START_S + DT_RANGE_S[0]) * WSPR_FS) / STEP);
  const sMax = Math.ceil(((WSPR_START_S + DT_RANGE_S[1]) * WSPR_FS) / STEP);
  const pw = (f, idx) => (f >= 0 && f < frames && idx >= 0 && idx < NFFT ? P[f * NFFT + idx] : 0);
  const toneIdx = (f0, dIdx, n) => Math.round(f0 + (dIdx * (n - 80.5)) / 161);

  const results = new Map();
  const metric = new Float64Array(4 * WSPR_SYMBOLS);
  const y = new Float64Array(WSPR_SYMBOLS);
  for (const c of cands) {
    let best = null;
    for (let f0 = c - 2; f0 <= c + 2; f0++) {
      for (const dHz of DRIFTS_HZ) {
        const dIdx = dHz / BIN_HZ;
        for (let s = sMin; s <= sMax; s++) {
          let m = 0;
          for (let n = 0; n < WSPR_SYMBOLS; n++) {
            const f = s + symFrames * n;
            const t = toneIdx(f0, dIdx, n);
            const v = (pw(f, t + 2) + pw(f, t + 6)) - (pw(f, t) + pw(f, t + 4));
            m += WSPR_SYNC[n] ? v : -v;
          }
          if (!best || m > best.m) best = { m, f0, dHz, dIdx, s };
        }
      }
    }
    if (!best || best.m <= 0) continue;
    // Soft data bits, from the amplitudes of the two tones the sync allows.
    let sumSq = 0;
    for (let n = 0; n < WSPR_SYMBOLS; n++) {
      const f = best.s + symFrames * n;
      const t = toneIdx(best.f0, best.dIdx, n) + 2 * WSPR_SYNC[n];
      y[n] = Math.sqrt(pw(f, t + 4)) - Math.sqrt(pw(f, t));
      sumSq += y[n] * y[n];
    }
    const rms = Math.sqrt(sumSq / WSPR_SYMBOLS) || 1;
    let a = 0;
    for (let n = 0; n < WSPR_SYMBOLS; n++) a += Math.abs(y[n] / rms);
    a /= WSPR_SYMBOLS;
    const s2 = Math.max(1 - a * a, 0.05);
    // The Fano metric of each code bit (in bits, minus R = ½).
    for (let p = 0; p < WSPR_SYMBOLS; p++) {
      const g = Math.max(-30, Math.min(30, (2 * a * (y[WSPR_ORDER[p]] / rms)) / s2));
      metric[2 * p + 1] = 0.5 - Math.log2(1 + Math.exp(-g));
      metric[2 * p] = 0.5 - Math.log2(1 + Math.exp(g));
    }
    const info = fanoDecode(metric);
    if (!info) continue;
    const msg = unpackMessage(info);
    if (!msg) continue;
    // Re-encode; count the symbols whose soft bit disagrees.
    const sym = channelSymbols(info);
    let errors = 0;
    let sig = 0;
    for (let n = 0; n < WSPR_SYMBOLS; n++) {
      const bit = sym[n] >> 1;
      if ((y[n] > 0 ? 1 : 0) !== bit) errors += 1;
      sig += pw(best.s + symFrames * n, toneIdx(best.f0, best.dIdx, n) + 2 * sym[n]) - noise;
    }
    if (errors > MAX_BIT_ERRORS * WSPR_SYMBOLS) continue;
    // The SNR in 2500 Hz (noise per bin over the window's 1.465 Hz noise bandwidth).
    const snrDb = 10 * Math.log10(Math.max(sig / WSPR_SYMBOLS, 1e-12) / (noise * (2_500 / (WSPR_FS / SYM))));
    const key = `${msg.call} ${msg.grid} ${msg.dBm}`;
    const row = {
      ...msg,
      audioHz: (best.f0 - NFFT / 2) * BIN_HZ + 1.5 * WSPR_TONE_HZ,
      dtS: (best.s * STEP) / WSPR_FS - delayS - WSPR_START_S,
      driftHz: best.dHz,
      snrDb: Math.round(snrDb),
      errors,
    };
    const prev = results.get(key);
    if (!prev || prev.snrDb < row.snrDb) results.set(key, row);
  }
  return [...results.values()];
}
