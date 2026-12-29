// App code (not a port).
// Aviation SELCAL on a VFO's 48 kHz audio, from ICAO Annex 10 Vol. III: two
// consecutive pulses of two simultaneous tones, each pulse 1.0 ± 0.25 s, the
// interval 0.2 ± 0.1 s, tones to ± 0.15 %. Each 40 ms frame (160 ms Hann
// window) asks which two tones of the table, under one common audio offset of
// up to ± 23 Hz (an SSB dial and a stick's ppm), hold most of the power of the
// band. A pulse is a run of frames naming the same pair; a code is two pulses
// with four different letters. Rows are exported like any decoder's.
import { createToneFrames } from '../tone/frames.js';
import { SELCAL_TONES, selcalRank } from './tables.js';

const WIN = 1280; // 160 ms at 8 kHz
const HOP = 320; // 40 ms
const FFT_SIZE = 4096;
const BAND_LO_HZ = 250;
const BAND_HI_HZ = 1700;
const OFFSET_BINS = 12; // ± 23 Hz in 1.95 Hz bins
const MIN_SHARE = 0.55; // of the band's power in the two tones
const MIN_SECOND_TONE = 0.12; // the weaker tone against the stronger (Annex 10: within 3 dB at the transmitter)
const MAX_MISSED_FRAMES = 3;
const PULSE_MIN_MS = 550;
const PULSE_MAX_MS = 1550;
const GAP_MAX_MS = 520;
const MAX_ROWS = 200;

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  const rows = [];
  let serial = 0;
  let dropped = 0;
  let messages = 0;
  let dirty = false;
  const makeView = () => Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
  let view = makeView();

  let run = null; // the pulse being read
  let pulse = null; // the closed first pulse

  function closeRun() {
    const r = run;
    run = null;
    if (!r) return;
    const durMs = r.lastMs - r.firstMs + (HOP * 1000) / 8000;
    if (durMs < PULSE_MIN_MS || durMs > PULSE_MAX_MS) return;
    const closed = { letters: r.letters, firstMs: r.firstMs, lastMs: r.lastMs, offsetHz: r.offsetSum / r.frames };
    if (pulse && closed.firstMs - pulse.lastMs <= GAP_MAX_MS && new Set([...pulse.letters, ...closed.letters]).size === 4) {
      emit(pulse, closed);
      pulse = null;
    } else {
      pulse = closed;
    }
  }

  function emit(a, b) {
    const pair = letters => [...letters].sort((x, y) => selcalRank(x) - selcalRank(y)).join('');
    const code = `${pair(a.letters)}-${pair(b.letters)}`;
    serial += 1;
    messages += 1;
    rows.push(Object.freeze({
      key: `s${serial}`,
      atMs: Math.round(a.firstMs),
      freqHz,
      code,
      extended: /[T-Z1-9]/.test(code),
      offsetHz: Math.round((a.offsetHz + b.offsetHz) / 2),
      text: `SELCAL ${code}`,
    }));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    dirty = true;
  }

  function onFrame(power, binHz, endMs) {
    const lo = Math.ceil(BAND_LO_HZ / binHz);
    const hi = Math.floor(BAND_HI_HZ / binHz);
    let total = 0;
    for (let k = lo; k <= hi; k++) total += power[k];
    let best = null;
    if (total > 0) {
      for (let off = -OFFSET_BINS; off <= OFFSET_BINS; off++) {
        let e1 = 0;
        let e2 = 0;
        let t1 = -1;
        let t2 = -1;
        for (let t = 0; t < SELCAL_TONES.length; t++) {
          const k = Math.round(SELCAL_TONES[t].hz / binHz) + off;
          const e = power[k - 1] + power[k] + power[k + 1];
          if (e > e1) { e2 = e1; t2 = t1; e1 = e; t1 = t; } else if (e > e2) { e2 = e; t2 = t; }
        }
        const share = (e1 + e2) / total;
        if (e2 >= e1 * MIN_SECOND_TONE && share >= MIN_SHARE && (!best || share - Math.abs(off) * 1e-4 > best.score)) {
          best = { score: share - Math.abs(off) * 1e-4, t1, t2, offsetHz: off * binHz };
        }
      }
    }
    const centreMs = endMs - ((WIN / 2) * 1000) / 8000;
    if (best) {
      const letters = [SELCAL_TONES[best.t1].letter, SELCAL_TONES[best.t2].letter].sort().join('');
      if (run && run.letters === letters) {
        run.lastMs = centreMs;
        run.frames += 1;
        run.offsetSum += best.offsetHz;
        run.missed = 0;
        return;
      }
      closeRun();
      run = { letters, firstMs: centreMs, lastMs: centreMs, frames: 1, offsetSum: best.offsetHz, missed: 0 };
    } else if (run && ++run.missed > MAX_MISSED_FRAMES) {
      closeRun();
    }
  }

  let frames = createToneFrames({ rateHz, win: WIN, hop: HOP, fftSize: FFT_SIZE, onFrame });

  return {
    process(block, blockRate, atMs) {
      const rate = blockRate > 0 && Number.isFinite(blockRate) ? blockRate : frames.rateHz;
      if (rate !== frames.rateHz) frames = createToneFrames({ rateHz: rate, win: WIN, hop: HOP, fftSize: FFT_SIZE, onFrame });
      frames.process(block, Number.isFinite(atMs) ? atMs : now());
    },
    snapshot() {
      if (dirty) {
        dirty = false;
        view = makeView();
      }
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
    },
    reset() {
      frames.reset();
      run = null;
      pulse = null;
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      run = null;
      pulse = null;
      view = makeView();
    },
  };
}
