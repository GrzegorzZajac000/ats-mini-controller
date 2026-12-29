// App code (not a port).
// CTCSS and DCS identification on an NFM VFO's `fm` tap
// (tables and code facts in
// codes.js: EIA/TIA-603 tones, the DCS code list, Golay (23,12) after Lin
// and Costello). Textbook DSP, no reference implementation:
// - the 48 kHz discriminator is averaged in blocks of 8 (6 kHz), low-passed
//   at 300 Hz by a Blackman-windowed FIR and kept every 6th output: 1 kHz;
// - CTCSS: Hann-windowed Goertzel powers of the 50 tones over 1 s, every
//   0.5 s. A tone wins a window when it is ≥ 10 dB over the bank's median
//   and over the next tone, holds most of the band's energy, and reads
//   stronger than the same bank 1.25 Hz either side (a tone more than
//   ~0.6 Hz off is no listed tone); it is shown once it won 2 windows in a
//   row, and let go after 2 windows without it;
// - DCS: the app's demodulator DC-blocks the tap (one pole, 20 Hz), which
//   would drain a run of equal NRZ bits; the 1 kHz signal goes through that
//   filter's inverse (with a 1 Hz leak), then a zero-crossing clock at
//   134.4 Bd slices it into a 23-bit window matched against every rotation
//   of every listed codeword, normal and inverted. A code is shown once its
//   window matched 24 bits in a row (the word twice), let go after 69 bits
//   without.
// Output: view.table (kind, value, level dB re the tap's full deviation,
// since) and view.tone. Settings: `freqHz` only (the VFO).
import { CTCSS_TONES, DCS_BAUD, dcsWindowTable } from './codes.js';

const MID_RATE = 6000;
const OUT_RATE = 1000;
const FIR_TAPS = 121;
const CUTOFF_HZ = 300;
const WIN_S = 1;
const HOP_S = 0.5;
const MARGIN = 10; // 10 dB, as a power ratio
const PURITY_MIN = 0.25;
const OFFSET_HZ = 1.25;
const CTCSS_HOLD = 2;
const CTCSS_MISS = 2;
const DCS_MATCHES = 24;
const DCS_MISS = 69;
const DC_CORNER_HZ = 20;
const LEAK_HZ = 1;
const PLL_GAIN = 0.3;
const MAX_ROWS = 20;

const COLUMNS = Object.freeze([
  Object.freeze({ key: 'kind', labelKey: 'SdrDecoderTones.columns.kind', kind: 'text' }),
  Object.freeze({ key: 'value', labelKey: 'SdrDecoderTones.columns.value', kind: 'num' }),
  Object.freeze({ key: 'level', labelKey: 'SdrDecoderTones.columns.level', kind: 'num' }),
  Object.freeze({ key: 'since', labelKey: 'SdrDecoderTones.columns.since', kind: 'time' }),
]);

let windowTable = null;

function lowPass(rate) {
  const taps = new Float32Array(FIR_TAPS);
  const mid = (FIR_TAPS - 1) / 2;
  let sum = 0;
  for (let i = 0; i < FIR_TAPS; i++) {
    const x = i - mid;
    const sinc = x === 0 ? (2 * CUTOFF_HZ) / rate : Math.sin((2 * Math.PI * CUTOFF_HZ * x) / rate) / (Math.PI * x);
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (FIR_TAPS - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (FIR_TAPS - 1));
    taps[i] = sinc * w;
    sum += taps[i];
  }
  for (let i = 0; i < FIR_TAPS; i++) taps[i] /= sum;
  return taps;
}

function goertzel(buf, n, coeff) {
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s0 = buf[i] + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coeff * s1 * s2;
}

const toDb = amplitude => Math.round(20 * Math.log10(Math.max(amplitude, 1e-6)));

/** One rate's pipeline state (built again when the block rate changes). */
function makeChain(rateHz) {
  const m1 = Math.max(1, Math.round(rateHz / MID_RATE));
  const mid = rateHz / m1;
  const m2 = Math.max(1, Math.round(mid / OUT_RATE));
  const out = mid / m2;
  const n = Math.round(out * WIN_S);
  const hann = new Float32Array(n);
  for (let i = 0; i < n; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  const coeff = new Float64Array(CTCSS_TONES.length * 3);
  CTCSS_TONES.forEach((hz, k) => {
    coeff[k] = 2 * Math.cos((2 * Math.PI * hz) / out);
    coeff[CTCSS_TONES.length + k] = 2 * Math.cos((2 * Math.PI * (hz - OFFSET_HZ)) / out);
    coeff[2 * CTCSS_TONES.length + k] = 2 * Math.cos((2 * Math.PI * (hz + OFFSET_HZ)) / out);
  });
  return {
    rateHz, m1, m2, out, n, hop: Math.round(out * HOP_S), hann, coeff,
    taps: lowPass(mid),
    fir: new Float32Array(FIR_TAPS * 2),
    firAt: 0,
    acc: 0, c1: 0, c2: 0,
    win: new Float32Array(n), winAt: 0, filled: 0, sinceHop: 0,
    scratch: new Float32Array(n),
    powers: new Float64Array(CTCSS_TONES.length),
    sorted: new Float64Array(CTCSS_TONES.length),
    alpha: Math.exp((-2 * Math.PI * DC_CORNER_HZ) / out),
    leak: Math.exp((-2 * Math.PI * LEAK_HZ) / out),
    step: DCS_BAUD / out,
    y1: 0, u1: 0, phase: 0,
    reg: 0, bits: 0, runIndex: -1, runLen: 0, ampSum: 0, ampN: 0,
  };
}

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  if (!windowTable) windowTable = dcsWindowTable();
  const { map: dcsMap, labels: dcsLabels } = windowTable;
  let chain = makeChain(rateHz);
  let freqHz = settings.freqHz ?? null;
  // Detection state.
  let ctcss = -1; // index of the shown tone
  let ctcssPending = -1;
  let ctcssPendingCount = 0;
  let ctcssPendingSince = 0;
  let ctcssMisses = 0;
  let ctcssLevel = 0;
  let dcs = -1; // label index shown
  let dcsSince = 0;
  let dcsMisses = 0;
  let dcsRunSince = 0;
  let tone = null;
  const rows = [];
  let messages = 0;
  let view = null;
  let dirty = false;
  let atNow = 0;

  function upsert(kind, value, level, since) {
    const key = `${kind}:${value}`;
    const at = rows.findIndex(r => r.key === key);
    const prev = at >= 0 ? rows[at] : null;
    if (prev && prev.cells.level === level && prev.cells.since === since && at === 0) return;
    if (at >= 0) rows.splice(at, 1);
    rows.unshift(Object.freeze({ key, cells: Object.freeze({ kind, value, level, since }) }));
    if (rows.length > MAX_ROWS) rows.length = MAX_ROWS;
    dirty = true;
  }

  function setTone(next) {
    const same = tone === next || (tone && next && tone.kind === next.kind && tone.value === next.value
      && tone.inverted === next.inverted && tone.sinceMs === next.sinceMs);
    if (same) return;
    tone = next;
    dirty = true;
  }

  function evaluateWindow(c) {
    const n = c.n;
    const buf = c.scratch;
    let energy = 0;
    for (let i = 0, j = c.winAt; i < n; i++, j = j + 1 === n ? 0 : j + 1) {
      const v = c.win[j] * c.hann[i];
      buf[i] = v;
      energy += v * v;
    }
    const count = CTCSS_TONES.length;
    let best = -1;
    let bestP = 0;
    for (let k = 0; k < count; k++) {
      const p = goertzel(buf, n, c.coeff[k]);
      c.powers[k] = p;
      if (p > bestP) {
        bestP = p;
        best = k;
      }
    }
    let candidate = -1;
    if (best >= 0 && dcs < 0) {
      let next = 0;
      for (let k = 0; k < count; k++) if (k !== best && c.powers[k] > next) next = c.powers[k];
      c.sorted.set(c.powers);
      c.sorted.sort();
      const median = (c.sorted[(count >> 1) - 1] + c.sorted[count >> 1]) / 2;
      const purity = energy > 0 ? (3 * bestP) / (n * energy) : 0;
      if (bestP >= MARGIN * median && bestP >= MARGIN * next && purity >= PURITY_MIN
        && bestP >= goertzel(buf, n, c.coeff[count + best]) && bestP >= goertzel(buf, n, c.coeff[2 * count + best])) {
        candidate = best;
      }
    }
    if (candidate >= 0 && candidate === ctcssPending) ctcssPendingCount += 1;
    else {
      ctcssPending = candidate;
      ctcssPendingCount = candidate >= 0 ? 1 : 0;
      ctcssPendingSince = atNow;
    }
    if (ctcss >= 0) {
      if (candidate === ctcss) {
        ctcssMisses = 0;
        ctcssLevel = toDb((4 * Math.sqrt(bestP)) / n);
        upsert('CTCSS', CTCSS_TONES[ctcss], ctcssLevel, tone?.sinceMs ?? atNow);
      } else if (++ctcssMisses >= CTCSS_MISS) {
        ctcss = -1;
        ctcssMisses = 0;
        if (tone?.kind === 'ctcss') setTone(null);
      }
    }
    if (ctcss < 0 && candidate >= 0 && ctcssPendingCount >= CTCSS_HOLD) {
      ctcss = candidate;
      ctcssMisses = 0;
      messages += 1;
      ctcssLevel = toDb((4 * Math.sqrt(bestP)) / n);
      const since = ctcssPendingSince;
      setTone(Object.freeze({ kind: 'ctcss', value: CTCSS_TONES[ctcss], sinceMs: since }));
      upsert('CTCSS', CTCSS_TONES[ctcss], ctcssLevel, since);
    }
  }

  function dcsBit(c, bit, amp) {
    c.reg = (c.reg >>> 1) | (bit << 22);
    c.ampSum += amp;
    c.ampN += 1;
    if (c.bits < 23) {
      c.bits += 1;
      if (c.bits < 23) return;
    }
    const index = dcsMap.get(c.reg) ?? -1;
    if (index >= 0 && index === c.runIndex) c.runLen += 1;
    else {
      c.runIndex = index;
      c.runLen = index >= 0 ? 1 : 0;
      c.ampSum = amp;
      c.ampN = 1;
      dcsRunSince = atNow;
    }
    if (dcs >= 0) {
      if (index === dcs) dcsMisses = 0;
      else if (++dcsMisses >= DCS_MISS) {
        dcs = -1;
        dcsMisses = 0;
        if (tone?.kind === 'dcs') setTone(null);
      }
    }
    if (index >= 0 && c.runLen >= DCS_MATCHES && index !== dcs) {
      dcs = index;
      dcsMisses = 0;
      dcsSince = dcsRunSince;
      messages += 1;
      // A DCS signal is no CTCSS tone (its NRZ lines would read as one).
      if (ctcss >= 0) {
        ctcss = -1;
        ctcssMisses = 0;
      }
      const label = dcsLabels[dcs];
      setTone(Object.freeze({ kind: 'dcs', value: label.code, inverted: label.inverted, sinceMs: dcsSince }));
      upsert('DCS', `${label.code}${label.inverted ? 'I' : 'N'}`, toDb(c.ampSum / c.ampN), dcsSince);
    }
  }

  function sample1k(c, y) {
    c.win[c.winAt] = y;
    c.winAt = c.winAt + 1 === c.n ? 0 : c.winAt + 1;
    if (c.filled < c.n) c.filled += 1;
    if (++c.sinceHop >= c.hop) {
      c.sinceHop = 0;
      if (c.filled === c.n) evaluateWindow(c);
    }
    // DCS: undo the demodulator's DC blocker, then the bit clock.
    const u = c.leak * c.u1 + y - c.alpha * c.y1;
    c.y1 = y;
    const before = c.u1;
    c.u1 = u;
    let p = c.phase + c.step;
    if ((u > 0) !== (before > 0) && u !== before) {
      const frac = before / (before - u);
      let e = c.phase + frac * c.step;
      e -= Math.round(e);
      p -= PLL_GAIN * e;
    }
    if (c.phase < 0.5 && p >= 0.5) dcsBit(c, u > 0 ? 1 : 0, Math.abs(u));
    if (p >= 1) p -= 1;
    else if (p < 0) p += 1;
    c.phase = p;
  }

  function reset() {
    chain = makeChain(chain.rateHz);
    ctcss = -1;
    ctcssPending = -1;
    ctcssPendingCount = 0;
    ctcssMisses = 0;
    dcs = -1;
    dcsMisses = 0;
    tone = null;
    rows.length = 0;
    view = null;
    dirty = false;
  }

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== chain.rateHz) {
        chain = makeChain(blockRate);
      }
      const c = chain;
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const msPer = 1000 / c.rateHz;
      const { m1, m2, taps, fir } = c;
      for (let i = 0; i < block.length; i++) {
        c.acc += block[i];
        if (++c.c1 < m1) continue;
        const s = c.acc / m1;
        c.acc = 0;
        c.c1 = 0;
        fir[c.firAt] = s;
        fir[c.firAt + FIR_TAPS] = s;
        c.firAt = c.firAt + 1 === FIR_TAPS ? 0 : c.firAt + 1;
        if (++c.c2 < m2) continue;
        c.c2 = 0;
        // fir[firAt … firAt + taps) holds the last FIR_TAPS samples, oldest first.
        let y = 0;
        for (let k = 0, j = c.firAt; k < FIR_TAPS; k++, j++) y += taps[k] * fir[j];
        atNow = t0 + i * msPer;
        sample1k(c, y);
      }
    },
    snapshot() {
      if (dirty) {
        dirty = false;
        view = rows.length === 0 && tone === null ? null : Object.freeze({
          table: Object.freeze({ columns: COLUMNS, rows: Object.freeze(rows.slice()) }),
          tone,
        });
      }
      return view;
    },
    stats() {
      return { messages };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      void freqHz;
    },
    reset,
    dispose() {
      rows.length = 0;
      view = null;
    },
  };
}
