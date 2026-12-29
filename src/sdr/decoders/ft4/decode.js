// FT4 decoder: 7.5-second PCM capture -> decoded messages.
// Ported from kgoba/ft8_lib (MIT licence) ft8/decode.c: the FT4 paths of
// ftx_find_candidates (ft4_sync_score), ft4_extract_likelihood,
// ft4_extract_symbol and ftx_decode_candidate (CRC, then the XOR
// unscramble).
// Modified by Grzegorz Zając for ATS Mini Controller (2026): written in the
// shape of the app's FT8 port (src/decoders/ft8/decode.js: a flat candidate
// list instead of the heap, a dB waterfall built here at 32 000 / 3 Hz so
// one symbol is 512 samples and the FFT 1024); time oversampling 4 (ft8_lib
// uses 2: +4 of 40 decodes at -12 dB); the time-offset search widened from
// -10..20 blocks to -10..40 (a start up to ~1.9 s into the slot); and, for
// the time budget, two real windows per complex FFT, the sync index
// worked out once per candidate, one candidate per sync peak and a short
// belief-propagation pass before the full one. Reuses FT8's LDPC, CRC and
// message modules unchanged.

import { fftComplex, hannWindow, resampleLinear } from '../../../decoders/dsp.js';
import { FTX_LDPC_N, FTX_LDPC_K } from '../../../decoders/ft8/constants.js';
import { bpDecode } from '../../../decoders/ft8/ldpc.js';
import { computeCrc, extractCrc } from '../../../decoders/ft8/crc.js';
import { createHashBook, unpackMessage } from '../../../decoders/ft8/message.js';
import { createSubtractor } from '../../../decoders/ft8/subtract.js';
import {
  FT4_ND, FT4_NN, FT4_LENGTH_SYNC, FT4_NUM_SYNC, FT4_SYNC_OFFSET,
  FT4_COSTAS_PATTERN, FT4_GRAY_MAP, FT4_XOR_SEQUENCE, FT4_LENGTH_SYNC as SYNC_LEN,
} from './constants.js';

export { createHashBook };

export const FT4_WF_RATE = 32_000 / 3; // symbol = 512 samples
const BLOCK = 512; // one symbol period (0.048 s)
const NFFT = 1024; // 2 symbols -> 10.42 Hz bins
const TIME_OSR = 4;
const FREQ_OSR = 2;
const MAX_BIN_HZ = 3100;
const TONE_HZ = FT4_WF_RATE / BLOCK; // 20.833 Hz
const LDPC_ITERS = 25;
const MIN_OFFSET = -10;
const MAX_OFFSET = 40;
const NMS_FREQ_SUB = 2;
const NMS_TIME_SUB = 4;
const EARLY_ITERS = 3;
const EARLY_MAX_ERRORS = 15;
const FT4_BT = 1;
/** App change (not in ft8_lib): decoded stations are subtracted and the rest searched again. */
const PASSES = 3;
const PASS_BUDGET_MS = 1500;

/** The 105 channel tones of a decoded 174-bit codeword: R S1 D29 S2 D29 S3 D29 S4 R. */
function codewordTones(bits) {
  const tones = new Uint8Array(FT4_NN);
  let at = 0;
  for (let i = 1; i < FT4_NN - 1; i++) {
    const inSync = (i - 1) % FT4_SYNC_OFFSET;
    if (inSync < SYNC_LEN) tones[i] = FT4_COSTAS_PATTERN[Math.floor((i - 1) / FT4_SYNC_OFFSET)][inSync];
    else {
      tones[i] = FT4_GRAY_MAP[(bits[at] << 1) | bits[at + 1]];
      at += 2;
    }
  }
  return tones;
}

function computeWaterfall(samples) {
  const numBins = Math.floor(MAX_BIN_HZ / TONE_HZ);
  const numBlocks = Math.floor((samples.length - NFFT) / BLOCK) + 1;
  const blockStride = TIME_OSR * FREQ_OSR * numBins;
  const mag = new Float32Array(Math.max(0, numBlocks) * blockStride);
  const win = hannWindow(NFFT);
  const re = new Float32Array(NFFT);
  const im = new Float32Array(NFFT);
  const kMax = numBins * FREQ_OSR;
  const put = (base, k, p) => {
    mag[base + (k % FREQ_OSR) * numBins + Math.floor(k / FREQ_OSR)] = 10 * Math.log10(p + 1e-12);
  };
  for (let b = 0; b < numBlocks; b++) {
    // App change (not in ft8_lib): two real windows per complex FFT, one
    // in re and one in im, split by the conjugate symmetry; the same
    // powers, half the transforms.
    for (let ts = 0; ts < TIME_OSR; ts += 2) {
      const startA = b * BLOCK + ts * (BLOCK / TIME_OSR);
      const startB = startA + BLOCK / TIME_OSR;
      const hasA = startA + NFFT <= samples.length;
      const hasB = startB + NFFT <= samples.length;
      if (!hasA && !hasB) continue;
      for (let i = 0; i < NFFT; i++) {
        re[i] = hasA ? samples[startA + i] * win[i] : 0;
        im[i] = hasB ? samples[startB + i] * win[i] : 0;
      }
      fftComplex(re, im);
      const baseA = b * blockStride + ts * (FREQ_OSR * numBins);
      const baseB = baseA + FREQ_OSR * numBins;
      for (let k = 0; k < kMax; k++) {
        const j = (NFFT - k) & (NFFT - 1);
        // A = (Z[k] + conj Z[N−k]) / 2, B = (Z[k] − conj Z[N−k]) / 2j.
        const ar = (re[k] + re[j]) / 2;
        const ai = (im[k] - im[j]) / 2;
        const br = (im[k] + im[j]) / 2;
        const bi = (re[j] - re[k]) / 2;
        if (hasA) put(baseA, k, ar * ar + ai * ai);
        if (hasB && ts + 1 < TIME_OSR) put(baseB, k, br * br + bi * bi);
      }
    }
  }
  return { mag, numBins, numBlocks, blockStride, subStride: numBins };
}

function candMag(wf, cand, block, tone) {
  return wf.mag[(cand.timeOffset + block) * wf.blockStride
    + cand.timeSub * (FREQ_OSR * wf.numBins)
    + cand.freqSub * wf.subStride
    + cand.freqOffset + tone];
}

// The 16 sync symbols: block (1 + 33m + k), expected tone, and whether the
// time neighbours count (k > 0, k + 1 < 4), in ft4_sync_score's order.
const SYNC = (() => {
  const out = [];
  for (let m = 0; m < FT4_NUM_SYNC; m++) {
    for (let k = 0; k < FT4_LENGTH_SYNC; k++) out.push({ block: 1 + FT4_SYNC_OFFSET * m + k, sm: FT4_COSTAS_PATTERN[m][k], back: k > 0, fwd: k + 1 < FT4_LENGTH_SYNC });
  }
  return out;
})();

/**
 * ft4_sync_score: the four Costas groups at blocks 1–4, 34–37, 67–70,
 * 100–103 (app change: the waterfall index worked out once per candidate
 * instead of per lookup; the same sums in the same order).
 */
function syncScore(wf, cand) {
  const { mag, blockStride, numBlocks } = wf;
  const base = cand.timeOffset * blockStride + cand.timeSub * (FREQ_OSR * wf.numBins) + cand.freqSub * wf.subStride + cand.freqOffset;
  let score = 0;
  let n = 0;
  for (let i = 0; i < SYNC.length; i++) {
    const { block, sm, back, fwd } = SYNC[i];
    const abs = cand.timeOffset + block;
    if (abs < 0) continue;
    // ft4_sync_score breaks out of the group; every later block is further on, so all of them would.
    if (abs >= numBlocks) break;
    const at = base + block * blockStride + sm;
    const p = mag[at];
    if (sm > 0) { score += p - mag[at - 1]; n++; }
    if (sm < 3) { score += p - mag[at + 1]; n++; }
    if (back && abs > 0) { score += p - mag[at - blockStride]; n++; }
    if (fwd && abs + 1 < numBlocks) { score += p - mag[at + blockStride]; n++; }
  }
  return n > 0 ? score / n : -1e9;
}

/** ft4_extract_likelihood + ft4_extract_symbol, then ftx_normalize_logl. */
function extractLikelihood(wf, cand, log174) {
  log174.fill(0);
  const s2 = new Float32Array(4);
  for (let k = 0; k < FT4_ND; k++) {
    const symIdx = k + (k < 29 ? 5 : (k < 58 ? 9 : 13));
    const bitIdx = 2 * k;
    const block = cand.timeOffset + symIdx;
    if (block < 0 || block >= wf.numBlocks) continue;
    for (let j = 0; j < 4; j++) s2[j] = candMag(wf, cand, symIdx, FT4_GRAY_MAP[j]);
    log174[bitIdx] = Math.max(s2[2], s2[3]) - Math.max(s2[0], s2[1]);
    log174[bitIdx + 1] = Math.max(s2[1], s2[3]) - Math.max(s2[0], s2[2]);
  }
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

function packBits(bits, numBits) {
  const out = new Uint8Array(Math.ceil(numBits / 8));
  for (let i = 0; i < numBits; i++) if (bits[i]) out[i >> 3] |= 0x80 >> (i & 7);
  return out;
}

/**
 * Decode all FT4 messages found in a PCM capture of (about) one 7.5 s slot.
 * @returns {Array<{text: string, type: string, freqHz: number, dtSec: number, score: number}>}
 */
export function decodeFt4(samples, sampleRate, { maxCandidates = 140, minScore = 6, hashes, passes = PASSES, budgetMs = PASS_BUDGET_MS, clock = () => performance.now() } = {}) {
  const resampled = resampleLinear(samples, sampleRate, FT4_WF_RATE);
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
    subtractor ??= createSubtractor({ rate: FT4_WF_RATE, sps: BLOCK, spacingHz: TONE_HZ, bt: FT4_BT, symbols: FT4_NN });
    // The waterfall's window is two symbols: a symbol at block b starts half a symbol in.
    for (const f of found) {
      if (clock() - started > budgetMs) return results;
      subtractor.subtract(pcm, codewordTones(f.bits), f.freqHz, f.start + BLOCK / 2);
    }
  }
  return results;
}

/** One search of the audio; what it decodes goes on `results`, and comes back with its codeword's bits. */
function searchPass(pcm, { maxCandidates, minScore, seen, results, hashes }) {
  const wf = computeWaterfall(pcm);
  if (wf.numBlocks <= 0) return [];
  const candidates = [];
  const maxOffset = Math.min(MAX_OFFSET, wf.numBlocks - FT4_NN + 10);
  for (let timeSub = 0; timeSub < TIME_OSR; timeSub++) {
    for (let freqSub = 0; freqSub < FREQ_OSR; freqSub++) {
      for (let timeOffset = MIN_OFFSET; timeOffset < maxOffset; timeOffset++) {
        for (let freqOffset = 0; freqOffset + 3 < wf.numBins; freqOffset++) {
          const cand = { timeSub, freqSub, timeOffset, freqOffset, score: 0 };
          cand.score = syncScore(wf, cand);
          if (cand.score >= minScore) candidates.push(cand);
        }
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  // App change (not in ft8_lib): one candidate per sync peak. A signal
  // scores at many neighbouring time and frequency offsets, and every
  // failed LDPC decode costs its full iterations; a candidate within
  // NMS_FREQ_SUB sub-bins (one tone) and NMS_TIME_SUB sub-blocks (one
  // symbol) of a stronger kept one is dropped.
  const kept = [];
  for (const cand of candidates) {
    if (kept.length >= maxCandidates) break;
    const f = cand.freqOffset * FREQ_OSR + cand.freqSub;
    const t = cand.timeOffset * TIME_OSR + cand.timeSub;
    if (kept.some(k => Math.abs(k.f - f) <= NMS_FREQ_SUB && Math.abs(k.t - t) <= NMS_TIME_SUB)) continue;
    kept.push({ cand, f, t });
  }
  const found = [];
  const log174 = new Float32Array(FTX_LDPC_N);
  for (const { cand } of kept) {
    extractLikelihood(wf, cand, log174);
    // App change (not in ft8_lib; for the time budget): a short belief-propagation pass
    // first; a candidate still far from a codeword after it is noise and
    // costs no full decode.
    if (bpDecode(log174, EARLY_ITERS).errors > EARLY_MAX_ERRORS) continue;
    const { plain, errors } = bpDecode(log174, LDPC_ITERS);
    if (errors > 0) continue;
    const a91 = packBits(plain, FTX_LDPC_K);
    const crcExtracted = extractCrc(a91);
    a91[9] &= 0xf8;
    a91[10] = 0;
    a91[11] = 0;
    if (computeCrc(a91, 96 - 14) !== crcExtracted) continue;
    const payload = new Uint8Array(10);
    for (let i = 0; i < 10; i++) payload[i] = a91[i] ^ FT4_XOR_SEQUENCE[i];
    const hash = payload.join(',');
    if (seen.has(hash)) continue;
    seen.add(hash);
    const msg = unpackMessage(payload, hashes);
    if (!msg) continue;
    const freqHz = (cand.freqOffset * FREQ_OSR + cand.freqSub) * (FT4_WF_RATE / NFFT);
    const start = cand.timeOffset * BLOCK + cand.timeSub * (BLOCK / TIME_OSR);
    results.push({ text: msg.text, type: msg.type, freqHz, dtSec: start / FT4_WF_RATE, score: cand.score });
    found.push({ bits: plain.slice(), freqHz, start });
  }
  return found;
}
