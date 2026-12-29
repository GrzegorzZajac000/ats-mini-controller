// App code (not a port).
// Morse ident reader for navaids and beacons: ICAO Annex 10 Vol I §3.3.6.5 and
// §3.1.3.9 (international Morse, about 7 wpm, 1 020 Hz ± 50 Hz, repeated) and
// ITU-R M.1677 timing (dash = 3 units, gaps 1 / 3 / 7 units; the code table is
// src/decoders/morse.js, imported unchanged).
//
// CwDecoder is tried first; at 10 %
// depth and 15 dB CNR it read an ident as "E T T T T TTT T TTT R" (its
// adaptive threshold follows noise spikes), so this file keeps its own
// key-down/key-up timing, which has the advantage of knowing what it looks for
// (a known pitch, a known speed range and repetition):
//   tone power at the pitch in 8 ms blocks, over the power in two reference
//   bins 250 Hz either side (same bandwidth, so the ratio is a tone-to-noise
//   ratio whatever the level) → median of five blocks → key on/off with
//   hysteresis → marks shorter than 60 ms dropped, gaps shorter than 60 ms
//   bridged → one WORD is the marks between two gaps of a second or more →
//   its unit is the one (4–14 wpm) at which all marks and gaps are 1 or 3
//   units → letters → text. An ident is reported only after two EQUAL words
//   in a row, which is what keeps noise and speech from naming a station.
// Pure and safe in a Worker (no filters.js).
import { MORSE_TO_CHAR } from '../../../decoders/morse.js';

export const IDENT_MIN_WPM = 4;
export const IDENT_MAX_WPM = 14;
/** A word whose marks and gaps fit their units worse than this (mean relative error) is not Morse. */
export const IDENT_MAX_FIT_ERROR = 0.25;
/** Two repeats further apart than this are not "consecutive" (Annex 10: at least every 30 s). */
export const IDENT_REPEAT_WINDOW_MS = 45_000;
/** The same text is not reported again within this long (stream time). */
export const IDENT_QUIET_MS = 60_000;
/** A gap this long ends a word (letter gaps are 3 units: 0.9 s at the slowest speed). */
export const WORD_GAP_MS = 1_000;
const BLOCK_MS = 8;
const SMOOTH_BLOCKS = 5; // a median of five blocks, centred: edges stay where the tone's are
const REF_OFFSET_HZ = 250;
const TONE_SPREAD_HZ = 40;
const ON_RATIO = 5; // tone / reference power to key on (6 dB); near the geometric middle of noise (1) and tone (30)
const OFF_RATIO = 3;
const MIN_MARK_MS = 80; // the shortest legal dit (14 wpm) is 86 ms
const MIN_GAP_MS = 40;
const MAX_WORD_MARKS = 40;
const WORD_RE = /^[A-Z0-9]{2,6}$/;

function goertzel(x, from, n, w) {
  const coeff = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < from + n; i++) {
    const s0 = x[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

/** Decode one word from marks/gaps (ms); { text, unitMs, error } or null. */
export function decodeWord(marks, gaps) {
  if (marks.length < 2 || marks.length > MAX_WORD_MARKS) return null;
  let best = null;
  for (let wpm = IDENT_MAX_WPM; wpm >= IDENT_MIN_WPM; wpm -= 0.25) {
    const unit = 1200 / wpm;
    let err = 0;
    for (const m of marks) err += Math.min(Math.abs(Math.log(m / unit)), Math.abs(Math.log(m / (3 * unit))));
    for (const g of gaps) err += Math.min(Math.abs(Math.log(g / unit)), Math.abs(Math.log(g / (3 * unit))));
    err /= marks.length + gaps.length;
    if (!best || err < best.error) best = { unit, error: err };
  }
  if (!best || best.error > IDENT_MAX_FIT_ERROR) return null;
  let code = '';
  let text = '';
  marks.forEach((m, i) => {
    if (i > 0 && gaps[i - 1] >= 2 * best.unit) {
      text += MORSE_TO_CHAR[code] ?? '?';
      code = '';
    }
    code += m >= 2 * best.unit ? '-' : '.';
  });
  text += MORSE_TO_CHAR[code] ?? '?';
  return { text, unitMs: best.unit, error: best.error };
}

/**
 * @param {{ rateHz: number, pitchHz: number, onIdent: (text: string, info: { atMs: number, wpm: number, snrDb: number }) => void }} options
 * @returns {{ push(samples: Float32Array, atMs: number): void, reset(): void }}
 */
export function createMorseIdent({ rateHz, pitchHz, onIdent }) {
  const block = Math.max(16, Math.round((rateHz * BLOCK_MS) / 1000));
  const blockMs = (block / rateHz) * 1000;
  // Annex 10 allows ±50 Hz and an 8 ms window is 125 Hz wide: look at three bins and keep the strongest.
  const wTones = [-TONE_SPREAD_HZ, 0, TONE_SPREAD_HZ].map(d => (2 * Math.PI * (pitchHz + d)) / rateHz);
  const wLo = (2 * Math.PI * Math.max(50, pitchHz - REF_OFFSET_HZ)) / rateHz;
  const wHi = (2 * Math.PI * Math.min(rateHz / 2 - 50, pitchHz + REF_OFFSET_HZ)) / rateHz;
  let pending = new Float32Array(0);
  let originMs = null; // stream time of block 0, from the first push
  let blockNo = 0;
  let ratios = new Float64Array(SMOOTH_BLOCKS);
  let keyed = false;
  let runStart = 0; // block number the current run began at
  let marks = []; // ms
  let gaps = []; // ms, gaps[i] between marks[i] and marks[i + 1]
  let lastMarkEnd = -1; // block number
  let markRatio = 0; // summed ratio over the word's key-down blocks
  let markBlocks = 0;
  let last = null; // { text, atMs }
  let reported = null;

  function endWord(atBlock) {
    const word = decodeWord(marks, gaps);
    const snrRatio = markBlocks ? markRatio / markBlocks : 0;
    marks = [];
    gaps = [];
    markRatio = 0;
    markBlocks = 0;
    lastMarkEnd = -1;
    if (!word || !WORD_RE.test(word.text)) {
      last = null;
      return;
    }
    const atMs = (originMs ?? 0) + atBlock * blockMs;
    if (last && last.text === word.text && atMs - last.atMs <= IDENT_REPEAT_WINDOW_MS) {
      if (!reported || reported.text !== word.text || atMs - reported.atMs >= IDENT_QUIET_MS) {
        reported = { text: word.text, atMs };
        onIdent(word.text, { atMs, wpm: Math.round(1200 / word.unitMs), snrDb: 10 * Math.log10(Math.max(snrRatio, 1e-6)) });
      }
    }
    last = { text: word.text, atMs };
  }

  function closeMark(endBlock) {
    const ms = (endBlock - runStart) * blockMs;
    if (ms < MIN_MARK_MS) return;
    if (lastMarkEnd >= 0) {
      const gap = (runStart - lastMarkEnd) * blockMs;
      if (gap < MIN_GAP_MS && marks.length) {
        // bridge: the previous mark continues through this one
        marks[marks.length - 1] += gap + ms;
        lastMarkEnd = endBlock;
        return;
      }
      gaps.push(gap);
    }
    marks.push(ms);
    lastMarkEnd = endBlock;
  }

  function step(ratio) {
    ratios[blockNo % SMOOTH_BLOCKS] = ratio;
    blockNo++;
    if (blockNo < SMOOTH_BLOCKS) return;
    const sorted = Array.from(ratios).sort((a, b) => a - b);
    const smooth = sorted[SMOOTH_BLOCKS >> 1];
    const lag = SMOOTH_BLOCKS >> 1;
    const now = keyed ? smooth >= OFF_RATIO : smooth >= ON_RATIO;
    if (now && !keyed) {
      keyed = true;
      runStart = blockNo - lag - 1; // the median is centred: it describes the block `lag` back
    } else if (!now && keyed) {
      keyed = false;
      closeMark(blockNo - lag - 1);
    }
    if (keyed) {
      markRatio += smooth;
      markBlocks++;
    } else if (lastMarkEnd >= 0 && (blockNo - lastMarkEnd) * blockMs >= WORD_GAP_MS) {
      endWord(lastMarkEnd);
    }
  }

  return {
    push(samples, atMs) {
      if (originMs === null) originMs = Number.isFinite(atMs) ? atMs : 0;
      let buf = samples;
      if (pending.length) {
        buf = new Float32Array(pending.length + samples.length);
        buf.set(pending, 0);
        buf.set(samples, pending.length);
      }
      let at = 0;
      while (at + block <= buf.length) {
        const p = Math.max(goertzel(buf, at, block, wTones[0]), goertzel(buf, at, block, wTones[1]), goertzel(buf, at, block, wTones[2]));
        const ref = (goertzel(buf, at, block, wLo) + goertzel(buf, at, block, wHi)) / 2;
        step(p / Math.max(ref, 1e-20));
        at += block;
      }
      pending = at < buf.length ? buf.slice(at) : new Float32Array(0);
    },
    reset() {
      pending = new Float32Array(0);
      blockNo = 0;
      originMs = null;
      ratios = new Float64Array(SMOOTH_BLOCKS);
      keyed = false;
      marks = [];
      gaps = [];
      lastMarkEnd = -1;
      markRatio = 0;
      markBlocks = 0;
      last = null;
      reported = null;
    },
  };
}
