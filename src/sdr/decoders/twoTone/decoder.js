// App code (not a port).
// Two-tone sequential paging on a VFO's 48 kHz audio: a pure tone followed at
// once by a second pure tone. Systems choose their own tone plans, so nothing
// is matched against a table; the decoder reports what it measures. Each 20 ms
// frame (64 ms Hann window) takes the band's strongest peak (log-parabolic
// interpolation, textbook) and how much of the band's power it holds. A
// segment is a run of such frames within 1.5 % of each other; a page is two
// segments back to back. Rows are exported like any decoder's.
import { createToneFrames } from '../tone/frames.js';

const WIN = 512; // 64 ms at 8 kHz
const HOP = 160; // 20 ms
const FFT_SIZE = 2048;
const BAND_LO_HZ = 280; // above CTCSS
const BAND_HI_HZ = 3000;
const PEAK_HALF_WIDTH = 3; // bins counted as the tone
const MIN_PURITY = 0.7;
const CONTINUITY = 0.015;
const MAX_MISSED_FRAMES = 2;
const MIN_FRAMES = 8;
const FIRST_MIN_MS = 250;
const FIRST_MAX_MS = 3500;
const SECOND_MIN_MS = 400;
const SECOND_MAX_MS = 15_000;
const GAP_MAX_MS = 200;
const MIN_SPLIT = 0.015; // |ln(fB / fA)|
const MAX_ROWS = 200;

const median = values => values.slice().sort((a, b) => a - b)[values.length >> 1];

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  const rows = [];
  let serial = 0;
  let dropped = 0;
  let messages = 0;
  let dirty = false;
  const makeView = () => Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
  let view = makeView();

  let seg = null; // the open segment
  let prev = null; // the last closed segment

  function closeSeg() {
    const s = seg;
    seg = null;
    if (!s || s.freqs.length < MIN_FRAMES) return;
    const closed = { hz: median(s.freqs), startMs: s.startMs, endMs: s.endMs, durMs: s.endMs - s.startMs };
    if (prev && closed.startMs - prev.endMs <= GAP_MAX_MS
      && prev.durMs >= FIRST_MIN_MS && prev.durMs <= FIRST_MAX_MS
      && closed.durMs >= SECOND_MIN_MS && closed.durMs <= SECOND_MAX_MS
      && Math.abs(Math.log(closed.hz / prev.hz)) >= MIN_SPLIT) {
      emit(prev, closed);
      prev = null;
    } else {
      prev = closed;
    }
  }

  function emit(a, b) {
    serial += 1;
    messages += 1;
    const toneA = Math.round(a.hz);
    const toneB = Math.round(b.hz);
    const durA = Math.round(a.durMs);
    const durB = Math.round(b.durMs);
    rows.push(Object.freeze({
      key: `s${serial}`,
      atMs: Math.round(a.startMs),
      freqHz,
      toneAHz: Math.round(a.hz * 10) / 10,
      toneBHz: Math.round(b.hz * 10) / 10,
      toneAMs: durA,
      toneBMs: durB,
      text: `${toneA} Hz (${durA} ms) + ${toneB} Hz (${durB} ms)`,
      labels: [['SdrDecoderTwoTone.rows.page', { toneA, toneB, durA, durB }]],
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
    let peak = lo;
    for (let k = lo; k <= hi; k++) {
      total += power[k];
      if (power[k] > power[peak]) peak = k;
    }
    let inTone = 0;
    for (let k = peak - PEAK_HALF_WIDTH; k <= peak + PEAK_HALF_WIDTH; k++) inTone += power[k];
    let hz = null;
    if (total > 0 && inTone / total >= MIN_PURITY && peak > lo && peak < hi) {
      const a = Math.log(power[peak - 1] + 1e-30);
      const b = Math.log(power[peak] + 1e-30);
      const c = Math.log(power[peak + 1] + 1e-30);
      const denom = a - 2 * b + c;
      hz = (peak + (denom < 0 ? (0.5 * (a - c)) / denom : 0)) * binHz;
    }
    if (hz !== null) {
      if (seg && Math.abs(hz - seg.ref) / seg.ref <= CONTINUITY) {
        seg.freqs.push(hz);
        seg.endMs = endMs;
        seg.missed = 0;
        return;
      }
      closeSeg();
      seg = { ref: hz, freqs: [hz], startMs: endMs - (WIN * 1000) / 8000, endMs, missed: 0 };
    } else if (seg && ++seg.missed > MAX_MISSED_FRAMES) {
      closeSeg();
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
      seg = null;
      prev = null;
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      seg = null;
      prev = null;
      view = makeView();
    },
  };
}
