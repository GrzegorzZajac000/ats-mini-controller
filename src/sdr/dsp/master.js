// The master bus (Audio → Filter/Bass/Treble): a preset band filter plus
// two tone shelves, run in place over the stereo mix on the main thread
// before it posts to the worklet. The worklet stays a dumb player (gain +
// ring buffer); a dozen biquads per block cost nothing here and keep all
// DSP state in one testable place. App code (not a port).
//
// Last in every chain, whatever the mode or the settings: a soft limiter.
// Measured on the real stick (R820T), 2026-10-16:
// WFM audio peaked at 2.82, 0.07–0.14 % of the samples
// beyond ±1, which the output clipped hard. Below SOFT_LIMIT_KNEE (−1 dBFS)
// a sample passes untouched (a −6 dBFS sine comes out bit-identical, no
// THD at all); above it, the excess is folded into the last dB by a tanh
// whose slope at the knee is 1 (continuous, monotonic, never past ±1). A
// static curve, no gain riding: nothing pumps, and only the rare peaks
// that would have clipped change.

import { IIRFilter } from './filters.js';
import { highShelfCoeffs, highpassCoeffs, lowShelfCoeffs, lowpassCoeffs, notchCoeffs } from './noise.js';
import { AUDIO_FILTER_PARAMS, BASS_SHELF_HZ, TREBLE_SHELF_HZ } from '../tuning.js';

function biquad({ b, a }) {
  return new IIRFilter(b, a);
}

export const SOFT_LIMIT_KNEE = 10 ** (-1 / 20);
const HEADROOM = 1 - SOFT_LIMIT_KNEE;

/** In place: samples beyond ±SOFT_LIMIT_KNEE folded into (knee, 1); the rest untouched. */
function softLimit(buffer) {
  for (let i = 0; i < buffer.length; i++) {
    const x = buffer[i];
    if (x > SOFT_LIMIT_KNEE) buffer[i] = SOFT_LIMIT_KNEE + HEADROOM * Math.tanh((x - SOFT_LIMIT_KNEE) / HEADROOM);
    else if (x < -SOFT_LIMIT_KNEE) buffer[i] = -SOFT_LIMIT_KNEE - HEADROOM * Math.tanh((-x - SOFT_LIMIT_KNEE) / HEADROOM);
  }
}

export class MasterChain {
  constructor({ sampleRate = 48000, filter = 'voice', bassDb = 0, trebleDb = 2 } = {}) {
    this.sampleRate = sampleRate;
    this.filter = filter;
    this.bassDb = bassDb;
    this.trebleDb = trebleDb;
    this.left = [];
    this.right = [];
    this.rebuild();
  }

  setFilter(filter) {
    if (filter === this.filter) return;
    this.filter = filter;
    this.rebuild();
  }

  setBassDb(db) {
    if (db === this.bassDb) return;
    this.bassDb = db;
    this.rebuild();
  }

  setTrebleDb(db) {
    if (db === this.trebleDb) return;
    this.trebleDb = db;
    this.rebuild();
  }

  setSampleRate(sampleRate) {
    if (sampleRate === this.sampleRate) return;
    this.sampleRate = sampleRate;
    this.rebuild();
  }

  reset() {
    for (const stage of [...this.left, ...this.right]) stage.reset();
  }

  // Rebuilds start clean (fresh state clicks faintly on a committed change;
  // the controls commit on blur/Enter, never on drag, so this is rare).
  rebuild() {
    const params = AUDIO_FILTER_PARAMS[this.filter] ?? {};
    const makers = [];
    if (params.highpassHz) makers.push(() => biquad(highpassCoeffs(params.highpassHz, this.sampleRate)));
    if (params.notchHz) makers.push(() => biquad(notchCoeffs(params.notchHz, this.sampleRate)));
    if (params.lowpassHz) makers.push(() => biquad(lowpassCoeffs(params.lowpassHz, this.sampleRate)));
    if (this.bassDb !== 0) {
      makers.push(() => biquad(lowShelfCoeffs(BASS_SHELF_HZ, this.sampleRate, this.bassDb)));
    }
    if (this.trebleDb !== 0) {
      makers.push(() => biquad(highShelfCoeffs(TREBLE_SHELF_HZ, this.sampleRate, this.trebleDb)));
    }
    this.left = makers.map(make => make());
    this.right = makers.map(make => make());
  }

  /** In place over one mono buffer: the filters and shelves, then the limiter. */
  processMono(buffer) {
    for (const stage of this.left) stage.processBlock(buffer, buffer);
    softLimit(buffer);
  }

  /** In place over an L/R pair (same length), each limited on its own. */
  processStereo(left, right) {
    for (const stage of this.left) stage.processBlock(left, left);
    for (const stage of this.right) stage.processBlock(right, right);
    softLimit(left);
    softLimit(right);
  }
}
