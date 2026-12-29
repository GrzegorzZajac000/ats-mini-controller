// App code (not a port).
// ITU-T Q.23 (frequencies, keypad) and Q.24 Table A-1 (receiver values):
// the per-window DTMF test and the digit timing.
// Goertzel after Lyons.
//
// Each analysis window is 20 ms of the 8 kHz signal, Hann-weighted, every
// 5 ms. A window shows key K when, in each group, one frequency holds at
// least 4× (6 dB) the power of every other one of that group (Q.24 §2.2:
// one and only one per group), the high-to-low level difference lies in
// TWIST_MIN_DB … TWIST_MAX_DB, the pair holds at least PURITY_MIN of the
// window's power, and neither tone's second harmonic reaches −20 dB of it
// (speech carries harmonic series; a DTMF pair does not: talk-off, §2.6).
//
// Timing (§2.5): consecutive windows of one key form a segment; a window's
// pair amplitude counts as "on" when it reaches half the segment's peak,
// which happens while the window centre lies inside the tone, so on-windows
// × 5 ms is the tone's length. A segment ends after GAP_FRAMES windows below
// half (a pause), or at once when another key shows. It is a digit when it
// was on for ON_FRAMES windows and both tones' frequency, measured from the
// phase advance between consecutive windows (±100 Hz unambiguous at 5 ms),
// is within the tolerance (median over the segment) and steady (no spread
// or glide beyond what noise gives; see steadyWithin). Gaps shorter than
// GAP_FRAMES windows are inside the digit (Q.24's signal interruption).
import { goertzelBank, goertzelPower } from './goertzel.js';

/** ITU-T Q.23: low and high groups (Hz) and the keypad, row = low, column = high. */
export const DTMF_LOW_HZ = Object.freeze([697, 770, 852, 941]);
export const DTMF_HIGH_HZ = Object.freeze([1209, 1336, 1477, 1633]);
export const DTMF_KEYS = '123A456B789C*0#D';

const HOP_MS = 5;
const WINDOW_MS = 20;
const ON_FRAMES = 7;
const GAP_FRAMES = 6;

/**
 * The receiver's decisions against Q.24 Table A-1 (Fascicle VI.1, 1988).
 * AT&T column: operate ≤ 1.5 %, non-operate ≥ 3.5 %, twist +4 / −8 dB,
 * signal ≥ 40 ms operates, ≤ 23 ms not, pause ≥ 40 ms, interruption ≤ 10 ms.
 * Danish column (note a: used by several European Administrations): operate
 * ≤ 1.5 % + 2 Hz (no non-operate value), twist max 6 dB, ≥ 40 ms / ≤ 20 ms,
 * pause ≥ 40 ms, interruption ≤ 20 ms. The receiver operates on the union
 * (twist −8 … +6 dB, interruptions up to 20 ms bridged) and decides between
 * each pair of limits: frequency at 2.5 % + 1 Hz, tone and pause at ~30 ms
 * (6 windows of 5 ms). burstEndMs is the row rule.
 */
export const DTMF_RECEIVER = Object.freeze({
  freqTolPct: 2.5,
  freqTolHz: 1,
  // −8 dB operates, plus the Hann window's loss on a high tone at its
  // operate limit (1633 Hz + 1.5 % + 2 Hz = 0.53 bin: −1.6 dB) and 0.4 dB.
  twistMinDb: -10,
  // +6 dB operates (Danish), plus the loss on a low tone at its limit (941 Hz:
  // 0.32 bin, −0.6 dB) and 0.4 dB. Q.24 sets no non-operate twist.
  twistMaxDb: 7,
  minToneMs: ON_FRAMES * HOP_MS,
  minPauseMs: GAP_FRAMES * HOP_MS,
  burstEndMs: 1500,
});

const GROUP_RATIO = 4;
// Measured on dtmfBurst (2152 digits, 12–15 dB, ±1.5 %, twist −8 … +6, 40–100 ms):
// at most 180 Hz/s from noise; the speech-like partials that pass every other
// test glide at 340–530 Hz/s.
const GLIDE_MAX_HZ_PER_S = 260;
const PURITY_MIN = 0.65;
const HARMONIC_RATIO = 0.01;
const HARMONIC_CLEAR_HZ = 3 * (1000 / WINDOW_MS); // 3 bins of the 20 ms window
const MIN_POWER = 1e-7; // −70 dBFS: silence is no digit
const MAX_FRAMES = 2000; // 10 s of one segment, then it is closed
const TWIST_LO = 10 ** (DTMF_RECEIVER.twistMinDb / 10);
const TWIST_HI = 10 ** (DTMF_RECEIVER.twistMaxDb / 10);
const FREQS = DTMF_LOW_HZ.concat(DTMF_HIGH_HZ);

const wrap = x => x - 2 * Math.PI * Math.round(x / (2 * Math.PI));

const middle = (list, from, to) => list.slice(from, to).sort((a, b) => a - b)[(to - from) >> 1];

/**
 * Is the frequency steady and close enough? The median deviation within
 * `limit`, and no glide: the medians of the first and the last half differ
 * by at most GLIDE_MAX_HZ_PER_S over the time between them. A
 * DTMF tone holds still; a speech partial moves with the pitch (talk-off,
 * Q.24 §2.6). `hopS` is the time between two values.
 */
function steadyWithin(values, n, limit, hopS) {
  const list = Array.from(values.subarray(0, n));
  if (Math.abs(middle(list, 0, n)) > limit) return false;
  if (n < 4) return true;
  const half = n >> 1;
  const glide = Math.abs(middle(list, n - half, n) - middle(list, 0, half)) / ((n - half) * hopS);
  return glide <= GLIDE_MAX_HZ_PER_S;
}

/**
 * The detector at one sample rate `fs` (≈ 8 kHz). `analyse(win, energy, centreMs)`
 * takes one Hann-weighted window (its length is `size`) and its Σ win², and calls
 * onDigit({ key, startMs, endMs }) for every finished digit.
 */
export function createDetector(fs, onDigit) {
  const size = Math.max(16, Math.round((WINDOW_MS * fs) / 1000));
  const hop = Math.max(1, Math.round((HOP_MS * fs) / 1000));
  const hopMs = (hop * 1000) / fs;
  const hann = new Float32Array(size);
  let sumW = 0;
  let sumW2 = 0;
  for (let i = 0; i < size; i++) {
    hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / size);
    sumW += hann[i];
    sumW2 += hann[i] * hann[i];
  }
  const norm = 2 / (sumW * sumW);
  const coeff = new Float64Array(8);
  const cosW = new Float64Array(8);
  const sinW = new Float64Array(8);
  const advance = new Float64Array(8);
  const coeff2 = new Float64Array(8);
  const limitHz = new Float64Array(8);
  FREQS.forEach((hz, k) => {
    const w = (2 * Math.PI * hz) / fs;
    coeff[k] = 2 * Math.cos(w);
    cosW[k] = Math.cos(w);
    sinW[k] = Math.sin(w);
    advance[k] = w * hop;
    coeff2[k] = 2 * Math.cos(2 * w);
    limitHz[k] = (DTMF_RECEIVER.freqTolPct / 100) * hz + DTMF_RECEIVER.freqTolHz;
  });
  const radPerHz = (2 * Math.PI * hop) / fs;
  const y = new Float64Array(16);
  const prev = new Float64Array(16);
  const power = new Float64Array(8);
  let prevKey = -1;
  // The open segment.
  let segKey = -1;
  let segStartMs = 0;
  let segN = 0;
  let segMax = 0;
  let trail = 0;
  const amps = new Float32Array(MAX_FRAMES);
  const devLow = new Float32Array(MAX_FRAMES);
  const devHigh = new Float32Array(MAX_FRAMES);
  let devN = 0;

  function close() {
    const key = segKey;
    segKey = -1;
    if (key < 0) return;
    const half = segMax / 2;
    let first = -1;
    let last = -1;
    let on = 0;
    for (let i = 0; i < segN; i++) {
      if (amps[i] >= half && amps[i] > 0) {
        if (first < 0) first = i;
        last = i;
        on += 1;
      }
    }
    if (on < ON_FRAMES || devN === 0) return;
    const hopS = hopMs / 1000;
    if (!steadyWithin(devLow, devN, limitHz[key >> 2], hopS) || !steadyWithin(devHigh, devN, limitHz[4 + (key & 3)], hopS)) return;
    onDigit({ key, startMs: segStartMs + first * hopMs - hopMs / 2, endMs: segStartMs + last * hopMs + hopMs / 2 });
  }

  function start(key, amp, centreMs) {
    segKey = key;
    segStartMs = centreMs;
    segN = 1;
    amps[0] = amp;
    segMax = amp;
    trail = 0;
    devN = 0;
  }

  /** One window's verdict: the key (−1: none) and the pair's amplitude. */
  function classify(win, energy) {
    const pWin = energy / sumW2;
    if (!(pWin > MIN_POWER)) return -1;
    goertzelBank(win, size, coeff, cosW, sinW, y);
    for (let k = 0; k < 8; k++) power[k] = (y[2 * k] * y[2 * k] + y[2 * k + 1] * y[2 * k + 1]) * norm;
    let lo = 0;
    let hi = 4;
    for (let k = 1; k < 4; k++) if (power[k] > power[lo]) lo = k;
    for (let k = 5; k < 8; k++) if (power[k] > power[hi]) hi = k;
    const pl = power[lo];
    const ph = power[hi];
    for (let k = 0; k < 4; k++) if (k !== lo && power[k] * GROUP_RATIO > pl) return -1;
    for (let k = 4; k < 8; k++) if (k !== hi && power[k] * GROUP_RATIO > ph) return -1;
    if (!(ph >= pl * TWIST_LO && ph <= pl * TWIST_HI)) return -1;
    if (!(pl + ph >= PURITY_MIN * pWin)) return -1;
    // A low tone's second harmonic (1394–1882 Hz) can sit within 3 bins of
    // the high tone itself, which would leak into it: tested only when clear.
    if (Math.abs(2 * FREQS[lo] - FREQS[hi]) >= HARMONIC_CLEAR_HZ
      && goertzelPower(win, size, coeff2[lo]) * norm > HARMONIC_RATIO * pl) return -1;
    if (goertzelPower(win, size, coeff2[hi]) * norm > HARMONIC_RATIO * ph) return -1;
    return lo * 4 + (hi - 4);
  }

  function deviation(k) {
    const now = Math.atan2(y[2 * k + 1], y[2 * k]);
    const before = Math.atan2(prev[2 * k + 1], prev[2 * k]);
    return wrap(now - before - advance[k]) / radPerHz;
  }

  return {
    size,
    hop,
    hann,
    /** Is a segment still open (a digit may still come)? */
    get open() {
      return segKey >= 0;
    },
    analyse(win, energy, centreMs) {
      const key = classify(win, energy);
      const amp = key >= 0 ? Math.sqrt(power[key >> 2] + power[4 + (key & 3)]) : 0;
      if (segKey >= 0 && key >= 0 && key !== segKey) close();
      if (segKey < 0) {
        if (key >= 0) start(key, amp, centreMs);
      } else {
        const a = key === segKey ? amp : 0;
        amps[segN++] = a;
        if (a > segMax) segMax = a;
        trail = a >= segMax / 2 && a > 0 ? 0 : trail + 1;
        if (trail >= GAP_FRAMES || segN >= MAX_FRAMES) close();
      }
      if (key >= 0 && key === prevKey && key === segKey && devN < MAX_FRAMES) {
        devLow[devN] = deviation(key >> 2);
        devHigh[devN] = deviation(4 + (key & 3));
        devN += 1;
      }
      prevKey = key;
      if (key >= 0) prev.set(y);
    },
    reset() {
      segKey = -1;
      prevKey = -1;
      segN = 0;
      devN = 0;
    },
  };
}
