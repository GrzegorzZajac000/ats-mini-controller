// FT8 decoder: 15-second PCM capture -> decoded messages.
//
// Pure DSP — no browser dependencies; runs unchanged in Node. Algorithms
// reimplemented in JS from kgoba/ft8_lib (MIT licence): STFT waterfall →
// Costas-pattern sync search → per-symbol log-likelihoods → (174,91)
// belief-propagation LDPC decode → CRC-14 check → payload unpacking.
//
// Batch, not streaming: FT8 is slot-synchronous (15 s), so callers collect
// a full window (ideally aligned to UTC :00/:15/:30/:45) and call decodeFt8.

import { fftComplex, hannWindow, resampleLinear } from '../dsp.js';
import {
  FT8_ND, FT8_NN, FT8_COSTAS_PATTERN, FT8_GRAY_MAP, FT8_TONE_SPACING,
  FTX_LDPC_N, FTX_LDPC_K,
} from './constants.js';
import { bpDecode } from './ldpc.js';
import { computeCrc, extractCrc } from './crc.js';
import { unpackMessage } from './message.js';
import { createSubtractor } from './subtract.js';

const WF_RATE = 12800; // internal rate: symbol = 2048 samples, nfft = 4096
const BLOCK = 2048; // one symbol period (0.16 s)
const NFFT = 4096; // 2 symbols -> 3.125 Hz bins
const TIME_OSR = 2;
const FREQ_OSR = 2;
const MAX_BIN_HZ = 3100; // audio passband upper limit worth searching
const LDPC_ITERS = 25;
const FT8_BT = 2;
/** App change (not in ft8_lib): decoded stations are subtracted and the rest searched again. */
const PASSES = 3;
const PASS_BUDGET_MS = 4000;

/** @private The 79 channel tones of a decoded 174-bit codeword. */
function codewordTones(bits) {
  const tones = new Uint8Array(FT8_NN);
  let at = 0;
  for (let i = 0; i < FT8_NN; i++) {
    if (i < 7) tones[i] = FT8_COSTAS_PATTERN[i];
    else if (i >= 36 && i < 43) tones[i] = FT8_COSTAS_PATTERN[i - 36];
    else if (i >= 72) tones[i] = FT8_COSTAS_PATTERN[i - 72];
    else {
      tones[i] = FT8_GRAY_MAP[(bits[at] << 2) | (bits[at + 1] << 1) | bits[at + 2]];
      at += 3;
    }
  }
  return tones;
}

/**
 * Build the magnitude waterfall (dB) from PCM.
 * Layout: mag[block][time_sub][freq_sub][bin], flattened.
 * @private
 */
function computeWaterfall(samples) {
  const numBins = Math.floor(MAX_BIN_HZ / 6.25);
  const numBlocks = Math.floor((samples.length - NFFT) / BLOCK) + 1;
  const blockStride = TIME_OSR * FREQ_OSR * numBins;
  const mag = new Float32Array(Math.max(0, numBlocks) * blockStride);
  const win = hannWindow(NFFT);
  const re = new Float32Array(NFFT);
  const im = new Float32Array(NFFT);

  for (let b = 0; b < numBlocks; b++) {
    for (let ts = 0; ts < TIME_OSR; ts++) {
      const start = b * BLOCK + ts * (BLOCK / TIME_OSR);
      if (start + NFFT > samples.length) {
        // Not enough tail samples: leave as zeros (treated as silence)
        continue;
      }
      for (let i = 0; i < NFFT; i++) {
        re[i] = samples[start + i] * win[i];
        im[i] = 0;
      }
      fftComplex(re, im);
      const base = b * blockStride + ts * (FREQ_OSR * numBins);
      for (let bin = 0; bin < numBins; bin++) {
        for (let fs = 0; fs < FREQ_OSR; fs++) {
          const k = bin * FREQ_OSR + fs;
          const p = re[k] * re[k] + im[k] * im[k];
          mag[base + fs * numBins + bin] = 10 * Math.log10(p + 1e-12);
        }
      }
    }
  }
  return { mag, numBins, numBlocks, blockStride, subStride: numBins };
}

/** @private Magnitude accessor for a candidate's symbol/tones. */
function candMag(wf, cand, block, tone) {
  const idx = (cand.timeOffset + block) * wf.blockStride
    + cand.timeSub * (FREQ_OSR * wf.numBins)
    + cand.freqSub * wf.subStride
    + cand.freqOffset + tone;
  return wf.mag[idx];
}

/** @private Costas sync score for one candidate placement. */
function syncScore(wf, cand) {
  let score = 0;
  let n = 0;
  for (let m = 0; m < 3; m++) {
    for (let k = 0; k < 7; k++) {
      const block = 36 * m + k;
      const abs = cand.timeOffset + block;
      if (abs < 0) continue;
      if (abs >= wf.numBlocks) break;
      const sm = FT8_COSTAS_PATTERN[k];
      const p = candMag(wf, cand, block, sm);
      if (sm > 0) { score += p - candMag(wf, cand, block, sm - 1); n++; }
      if (sm < 7) { score += p - candMag(wf, cand, block, sm + 1); n++; }
      if (k > 0 && abs > 0) {
        score += p - candMag(wf, cand, block - 1, sm);
        n++;
      }
      if (k + 1 < 7 && abs + 1 < wf.numBlocks) {
        score += p - candMag(wf, cand, block + 1, sm);
        n++;
      }
    }
  }
  return n > 0 ? score / n : -1e9;
}

/** @private Extract 174 bit log-likelihoods for a candidate. */
function extractLikelihood(wf, cand) {
  const log174 = new Float32Array(FTX_LDPC_N);
  const s2 = new Float32Array(8);
  const max4 = (a, b, c, d) => Math.max(a, b, c, d);
  for (let k = 0; k < FT8_ND; k++) {
    const symIdx = k + (k < 29 ? 7 : 14);
    const bitIdx = 3 * k;
    const block = cand.timeOffset + symIdx;
    if (block < 0 || block >= wf.numBlocks) continue; // leave zeros
    for (let j = 0; j < 8; j++) s2[j] = candMag(wf, cand, symIdx, FT8_GRAY_MAP[j]);
    log174[bitIdx] = max4(s2[4], s2[5], s2[6], s2[7]) - max4(s2[0], s2[1], s2[2], s2[3]);
    log174[bitIdx + 1] = max4(s2[2], s2[3], s2[6], s2[7]) - max4(s2[0], s2[1], s2[4], s2[5]);
    log174[bitIdx + 2] = max4(s2[1], s2[3], s2[5], s2[7]) - max4(s2[0], s2[2], s2[4], s2[6]);
  }
  // Normalize to unit-ish variance and apply ft8_lib's empirical scale
  let sum = 0;
  let sum2 = 0;
  for (let i = 0; i < FTX_LDPC_N; i++) {
    sum += log174[i];
    sum2 += log174[i] * log174[i];
  }
  const invN = 1 / FTX_LDPC_N;
  const variance = (sum2 - sum * sum * invN) * invN;
  const norm = Math.sqrt(24 / Math.max(variance, 1e-12));
  for (let i = 0; i < FTX_LDPC_N; i++) log174[i] *= norm;
  return log174;
}

/** @private bits (0/1 bytes) -> packed bytes MSB-first */
function packBits(bits, numBits) {
  const out = new Uint8Array(Math.ceil(numBits / 8));
  for (let i = 0; i < numBits; i++) {
    if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
  }
  return out;
}

/**
 * Decode all FT8 messages found in a PCM capture.
 * @param {Float32Array} samples PCM of (about) one 15 s slot
 * @param {number} sampleRate Input sample rate in Hz
 * @param {object} [options] Decoder options
 * @param {number} [options.maxCandidates] Sync candidates to try
 * @param {number} [options.minScore] Minimum sync score (dB-ish units)
 * @param {object} [options.hashes] Hash book (createHashBook), kept from slot to slot by the caller
 * @param {number} [options.passes] Search passes (each after subtracting the last one's decodes)
 * @param {number} [options.budgetMs] No further pass once this long has gone
 * @param {() => number} [options.clock] Milliseconds, for the budget
 * @returns {Array<{text: string, type: string, freqHz: number, dtSec: number, score: number}>} Unique decoded messages
 */
export function decodeFt8(samples, sampleRate, { maxCandidates = 140, minScore = 6, hashes, passes = PASSES, budgetMs = PASS_BUDGET_MS, clock = () => performance.now() } = {}) {
  const resampled = resampleLinear(samples, sampleRate, WF_RATE);
  if (resampled.length < NFFT + BLOCK) return [];
  // The subtraction writes on it: never on the caller's buffer.
  const pcm = resampled === samples ? samples.slice() : resampled;
  const started = clock();
  const seen = new Set();
  const results = [];
  let subtractor = null;
  for (let pass = 0; pass < passes; pass++) {
    const found = searchPass(pcm, { maxCandidates, minScore, seen, results, hashes });
    if (found.length === 0 || pass + 1 === passes || clock() - started > budgetMs) break;
    subtractor ??= createSubtractor({ rate: WF_RATE, sps: BLOCK, spacingHz: FT8_TONE_SPACING, bt: FT8_BT, symbols: FT8_NN });
    // The waterfall's window is two symbols: a symbol at block b starts half a symbol in.
    for (const f of found) {
      if (clock() - started > budgetMs) return results;
      subtractor.subtract(pcm, codewordTones(f.bits), f.freqHz, f.start + BLOCK / 2);
    }
  }
  return results;
}

/** @private One search of the audio; what it decodes goes on `results`, and comes back with its tones' bits. */
function searchPass(pcm, { maxCandidates, minScore, seen, results, hashes }) {
  const wf = computeWaterfall(pcm);
  if (wf.numBlocks <= 0) return [];

  // Candidate search (flat array + sort; simpler than ft8_lib's heap and
  // cheap at this candidate count)
  const candidates = [];
  for (let timeSub = 0; timeSub < TIME_OSR; timeSub++) {
    for (let freqSub = 0; freqSub < FREQ_OSR; freqSub++) {
      for (let timeOffset = -10; timeOffset < Math.min(20, wf.numBlocks - FT8_NN + 10); timeOffset++) {
        for (let freqOffset = 0; freqOffset + 7 < wf.numBins; freqOffset++) {
          const cand = { timeSub, freqSub, timeOffset, freqOffset };
          const score = syncScore(wf, cand);
          if (score >= minScore) candidates.push({ ...cand, score });
        }
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const found = [];
  for (const cand of candidates.slice(0, maxCandidates)) {
    const log174 = extractLikelihood(wf, cand);
    const { plain, errors } = bpDecode(log174, LDPC_ITERS);
    if (errors > 0) continue;

    const a91 = packBits(plain, FTX_LDPC_K);
    const crcExtracted = extractCrc(a91);
    a91[9] &= 0xf8;
    a91[10] = 0;
    a91[11] = 0;
    if (computeCrc(a91, 96 - 14) !== crcExtracted) continue;

    const hash = a91.slice(0, 10).join(',');
    if (seen.has(hash)) continue;
    seen.add(hash);

    const msg = unpackMessage(a91.subarray(0, 10), hashes);
    if (!msg) continue;
    const freqHz = (cand.freqOffset * FREQ_OSR + cand.freqSub) * (WF_RATE / NFFT);
    const start = cand.timeOffset * BLOCK + cand.timeSub * (BLOCK / TIME_OSR);
    results.push({ text: msg.text, type: msg.type, freqHz, dtSec: start / WF_RATE, score: cand.score });
    found.push({ bits: plain.slice(), freqHz, start });
  }
  return found;
}
