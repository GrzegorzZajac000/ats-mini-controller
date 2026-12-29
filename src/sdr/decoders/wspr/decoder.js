// Clean-room implementation of WSPR decoding, written
// from a specification built on G4JNT's WSPR description
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `wspr` decoder on a USB VFO's audio.
// It runs in the Worker (worker.js). The
// 48 kHz audio is mixed down by WSPR_CENTRE_HZ, low-passed and decimated to
// complex WSPR_FS (two 16-sample moving sums, then a FIR and 8:1), and each
// output sample is placed by its stream time in its even-minute UTC
// slot; a slot is decoded WSPR_DUE_MS after it ends, one still waiting when
// the next ends is skipped and counted, and one covered for less than
// WSPR_MIN_COVER is not decoded. Rows, table and spots carry the
// shape `{ atMs, call, grid, dBm, snrDb, dtS, freqHz, driftHz, mode: 'WSPR' }`.
import { FIRFilter } from '../../dsp/filters.js';
import { WSPR_SLOT_MS } from './constants.js';
import { WSPR_FS, decodeWsprSlot } from './decode.js';

/** The audio centre of the search window (1360 … 1640 Hz). */
export const WSPR_CENTRE_HZ = 1_500;
export const WSPR_SLOT_SAMPLES = (WSPR_SLOT_MS / 1000) * WSPR_FS;
export const WSPR_DUE_MS = 300;
export const WSPR_MIN_COVER = 0.9;
export const WSPR_REANCHOR_MS = 200;
const BOX = 16;
const MID_RATE = 48_000 / BOX;
const FIR_TAPS = 255;
const FIR_CUTOFF_HZ = 160;
const REANCHOR_SAMPLES = (WSPR_REANCHOR_MS / 1000) * WSPR_FS;
/** The front end's group delay (two moving sums, the FIR), seconds. */
const DELAY_S = (BOX - 1) / 48_000 + (FIR_TAPS - 1) / 2 / MID_RATE;
const MAX_ROWS = 500;
const MAX_SPOTS = 200;

const COLUMNS = Object.freeze([
  Object.freeze({ key: 'time', labelKey: 'SdrDecoderWspr.columns.time', kind: 'time' }),
  Object.freeze({ key: 'snr', labelKey: 'SdrDecoderWspr.columns.snr', kind: 'int' }),
  Object.freeze({ key: 'dt', labelKey: 'SdrDecoderWspr.columns.dt', kind: 'num' }),
  Object.freeze({ key: 'freq', labelKey: 'SdrDecoderWspr.columns.freq', kind: 'hz' }),
  Object.freeze({ key: 'drift', labelKey: 'SdrDecoderWspr.columns.drift', kind: 'num' }),
  Object.freeze({ key: 'call', labelKey: 'SdrDecoderWspr.columns.call', kind: 'text' }),
  Object.freeze({ key: 'grid', labelKey: 'SdrDecoderWspr.columns.grid', kind: 'text' }),
  Object.freeze({ key: 'dBm', labelKey: 'SdrDecoderWspr.columns.dBm', kind: 'int' }),
]);

export function createDecoder({ rateHz, settings = {}, now = () => Date.now(), decode = decodeWsprSlot } = {}) {
  let freqHz = Number.isFinite(settings.freqHz) ? settings.freqHz : null;
  let rate = 0;
  let factor = 1;
  let rot = 0;
  let cosStep = 1;
  let sinStep = 0;
  let pr = 1;
  let pi = 0;
  let count = 0;
  // Two moving sums (re, im) over BOX samples, then the FIR at MID_RATE.
  const h1r = new Float64Array(BOX);
  const h1i = new Float64Array(BOX);
  const h2r = new Float64Array(BOX);
  const h2i = new Float64Array(BOX);
  let s1r = 0;
  let s1i = 0;
  let s2r = 0;
  let s2i = 0;
  let hp = 0;
  let firR = null;
  let firI = null;
  let midPhase = 0;
  let nextAbs = null;
  /** @type {{ index: number, re: Float32Array, im: Float32Array, written: number } | null} */
  let cur = null;
  let pending = null;
  const spare = [];
  const rows = [];
  const tableRows = [];
  const spots = [];
  let dropped = 0;
  let messages = 0;
  let skipped = 0;
  let dirty = false;
  let view = null;

  function configure(r) {
    rate = r;
    factor = Math.max(1, Math.round(r / MID_RATE));
    const w = (2 * Math.PI * WSPR_CENTRE_HZ) / r;
    cosStep = Math.cos(w);
    sinStep = -Math.sin(w);
    pr = 1;
    pi = 0;
    count = 0;
    h1r.fill(0); h1i.fill(0); h2r.fill(0); h2i.fill(0);
    s1r = s1i = s2r = s2i = 0;
    hp = 0;
    rot = 0;
    firR = FIRFilter.lowPass(r / factor, FIR_CUTOFF_HZ, FIR_TAPS);
    firI = FIRFilter.lowPass(r / factor, FIR_CUTOFF_HZ, FIR_TAPS);
    midPhase = 0;
    nextAbs = null;
  }
  configure(rateHz);
  const decim = () => Math.max(1, Math.round(rate / factor / WSPR_FS));

  const buffers = () => {
    const b = spare.pop() ?? { re: new Float32Array(WSPR_SLOT_SAMPLES), im: new Float32Array(WSPR_SLOT_SAMPLES) };
    b.re.fill(0);
    b.im.fill(0);
    return b;
  };

  function roll(index) {
    if (cur && cur.written >= WSPR_MIN_COVER * WSPR_SLOT_SAMPLES) {
      if (pending) {
        skipped += 1;
        dirty = true;
        spare.push(pending);
      }
      pending = cur;
    } else if (cur) spare.push(cur);
    cur = { index, ...buffers(), written: 0 };
  }

  function decodePending() {
    const slot = pending;
    pending = null;
    const results = decode(slot.re, slot.im, { delayS: DELAY_S });
    spare.push({ re: slot.re, im: slot.im });
    const slotMs = slot.index * WSPR_SLOT_MS;
    let n = 0;
    for (const r of results.sort((a, b) => a.audioHz - b.audioHz)) {
      n += 1;
      messages += 1;
      const key = `w${slot.index}-${n}`;
      const hz = freqHz === null ? null : Math.round(freqHz + WSPR_CENTRE_HZ + r.audioHz);
      const dtS = Math.round(r.dtS * 10) / 10;
      const row = Object.freeze({
        key, atMs: slotMs, call: r.call, grid: r.grid, dBm: r.dBm, snrDb: r.snrDb, dtS, freqHz: hz,
        driftHz: r.driftHz, mode: 'WSPR', text: `${r.call} ${r.grid} ${r.dBm}`,
      });
      rows.push(row);
      tableRows.push(Object.freeze({
        key,
        cells: Object.freeze({ time: slotMs, snr: r.snrDb, dt: dtS, freq: hz, drift: r.driftHz, call: r.call, grid: r.grid, dBm: r.dBm }),
      }));
      if (rows.length > MAX_ROWS) {
        rows.shift();
        tableRows.shift();
        dropped += 1;
      }
      if (hz !== null) {
        const { key: _k, text: _t, ...spot } = row;
        spots.push(Object.freeze(spot));
        if (spots.length > MAX_SPOTS) spots.shift();
      }
    }
    if (n > 0) dirty = true;
  }

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) configure(blockRate);
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const d2 = decim();
      let abs = null;
      for (let i = 0; i < block.length; i++) {
        // Mix down by the centre (a rotating phasor, renormalised now and then).
        const x = block[i];
        const zr = x * pr;
        const zi = x * pi;
        const npr = pr * cosStep - pi * sinStep;
        pi = pr * sinStep + pi * cosStep;
        pr = npr;
        if (++rot === 4_096) {
          rot = 0;
          const g = 1 / Math.hypot(pr, pi);
          pr *= g;
          pi *= g;
        }
        s1r += zr - h1r[hp];
        s1i += zi - h1i[hp];
        h1r[hp] = zr;
        h1i[hp] = zi;
        s2r += s1r - h2r[hp];
        s2i += s1i - h2i[hp];
        h2r[hp] = s1r;
        h2i[hp] = s1i;
        hp = (hp + 1) % BOX;
        if (++count < factor) continue;
        count = 0;
        firR.push(s2r);
        firI.push(s2i);
        if (++midPhase < d2) continue;
        midPhase = 0;
        if (abs === null) {
          // The output's stream position; blocks stay contiguous while their times agree (FT4's rule).
          const anchor = Math.round(((t0 + (i * 1000) / rate) * WSPR_FS) / 1000);
          abs = nextAbs !== null && Math.abs(anchor - nextAbs) <= REANCHOR_SAMPLES ? nextAbs : anchor;
        }
        const index = Math.floor(abs / WSPR_SLOT_SAMPLES);
        if (!cur || cur.index !== index) roll(index);
        const at = abs - index * WSPR_SLOT_SAMPLES;
        cur.re[at] = firR.compute();
        cur.im[at] = firI.compute();
        cur.written += 1;
        abs += 1;
      }
      if (abs !== null) nextAbs = abs;
      const endMs = t0 + (block.length * 1000) / rate;
      if (pending && endMs >= (pending.index + 1) * WSPR_SLOT_MS + WSPR_DUE_MS) decodePending();
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({
        list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }),
        table: Object.freeze({ columns: COLUMNS, rows: Object.freeze(tableRows.slice()) }),
        spots: Object.freeze(spots.slice()),
      });
      return view;
    },
    stats() {
      return { messages, skipped, dropped };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = Number.isFinite(next.freqHz) ? next.freqHz : null;
    },
    reset() {
      if (cur) spare.push(cur);
      if (pending) spare.push(pending);
      cur = null;
      pending = null;
      configure(rate);
      rows.length = 0;
      tableRows.length = 0;
      spots.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      cur = null;
      pending = null;
      spare.length = 0;
      rows.length = 0;
      tableRows.length = 0;
      spots.length = 0;
      view = null;
    },
  };
}
