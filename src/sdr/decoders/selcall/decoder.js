// App code (not a port).
// Five-tone selcall on a VFO's 48 kHz audio,
// tone tables from tables.js: the ZVEI, CCIR/EEA tone frequencies and durations
// (Midian and CSI tone charts, ITU-R M.257 not read).
//
// Audio is averaged in pairs and low-passed (Hamming-windowed sinc, 31 taps,
// 3.1 kHz) down to 8 kHz. Every 4 ms a 12 ms window is asked one cheap
// question, "is this one sine?": x[i] + x[i+2] = 2a x[i+1] holds exactly for a
// sine of any frequency, so the least-squares fit's residual is 0 for a tone
// (about 0.3 for noise in this band, 0.015 and up for a vowel) and acos(a)
// gives its frequency to ~1 %. Runs of tonal frames that stay within 4 % of
// each other are TONE SEGMENTS; their edge frames (a window part noise) are cut
// by their own residual, the frequency is the median of what is left and a
// segment whose median residual is over 0.01 is not a tone (a break in the
// chain). This replaces a Goertzel bank over the union of the tables:
// a bank on every frame costs ~0.1x of an NFM channel and ~1 KB more code.
// A sequence is five or more segments back to back, every one a symbol of the
// same table at a duration the table allows; `auto` scores each table by
// frequency error and duration and keeps the best (the first in table order on
// a tie: ZVEI 1 and ZVEI 3 share tones, so a sequence with neither digit 0, a
// repeat tone nor a duration to tell them apart reads as ZVEI 1).
// Rows are exported like any decoder's.
import { SELCALL_IDS, SELCALL_TABLES } from './tables.js';

const TARGET_RATE = 8000;
const FIR_TAPS = 31;
const CUTOFF_HZ = 3100;
const WIN = 96; // frame window, samples at ~8 kHz (12 ms)
const HOP = 32; // 4 ms
const RING = 16384;
const RING_MASK = RING - 1;
const TONAL_MAX = 0.05;
const FREQ_LO = 350;
const FREQ_HI = 3000;
const CONTINUITY = 0.04; // frame-to-segment coarse frequency
const MIN_FRAMES = 3;
const PURE_TONALITY = 0.01; // a tone's median residual (0.000-0.004 at 15-30 dB SNR); a vowel's is 0.015 and up
const MAX_SEG_MS = 300;
const SYMBOL_TOL = 0.035; // |ln(f / table tone)|
const DUR_MIN = 0.55;
const DUR_MAX = 1.6;
const DUR_WEIGHT = 0.1;
const MERGE_MS = 16;
const MERGE_TOL = 0.045;
const GAP_MS = 24; // longer than this between two tones ends the chain
const END_MS = 60; // silence after the last tone that closes the sequence
const MIN_TONES = 5;
const MAX_TONES = 16;
const MAX_ROWS = 200;
const MID = (FIR_TAPS - 1) / 2;

function lowPass(rate) {
  const taps = new Float32Array(FIR_TAPS);
  const fc = Math.min(CUTOFF_HZ, rate * 0.45) / rate;
  let sum = 0;
  for (let i = 0; i < FIR_TAPS; i++) {
    const x = i - MID;
    const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    taps[i] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FIR_TAPS - 1)));
    sum += taps[i];
  }
  for (let i = 0; i < FIR_TAPS; i++) taps[i] /= sum;
  return taps;
}

export function createDecoder({ rateHz = 48_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let standard = SELCALL_IDS.includes(settings.standard) ? settings.standard : 'auto';
  const rows = [];
  let serial = 0;
  let dropped = 0;
  let messages = 0;
  let dirty = false;
  const makeView = () => Object.freeze({ list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }) });
  let view = makeView();

  const ids = () => (standard === 'auto' ? SELCALL_IDS : [standard]);

  // ---- sequences ---------------------------------------------------------
  let chain = []; // segments back to back
  function classify(segs) {
    let best = null;
    for (const id of ids()) {
      const t = SELCALL_TABLES[id];
      const syms = [];
      let errSum = 0;
      let durSum = 0;
      let ok = true;
      for (const s of segs) {
        let bestErr = Infinity;
        let sym = null;
        for (let k = 0; k < 10; k++) {
          const e = Math.abs(Math.log(s.freqHz / t.digitsHz[k]));
          if (e < bestErr) { bestErr = e; sym = k; }
        }
        const er = Math.abs(Math.log(s.freqHz / t.repeatHz));
        if (er < bestErr) { bestErr = er; sym = 'R'; }
        const ratio = s.durMs / t.toneMs;
        if (bestErr > SYMBOL_TOL || ratio < DUR_MIN || ratio > DUR_MAX) { ok = false; break; }
        syms.push(sym);
        errSum += bestErr;
        durSum += Math.abs(Math.log(ratio));
      }
      if (!ok) continue;
      let digits = '';
      let prev = null;
      for (const sym of syms) {
        if (sym === 'R') {
          if (prev === null) { ok = false; break; }
          digits += prev;
          prev = null; // the next equal digit is a plain digit again
        } else {
          digits += String(sym);
          prev = String(sym);
        }
      }
      if (!ok) continue;
      const score = errSum / segs.length + (DUR_WEIGHT * durSum) / segs.length;
      if (!best || score < best.score - 1e-9) best = { id, digits, score };
    }
    return best;
  }

  function finishChain() {
    const segs = chain;
    chain = [];
    if (segs.length < MIN_TONES || segs.length > MAX_TONES || segs.some(s => !s.pure)) return;
    const hit = classify(segs);
    if (!hit) return;
    serial += 1;
    messages += 1;
    const first = segs[0];
    const last = segs[segs.length - 1];
    rows.push(Object.freeze({
      key: `s${serial}`,
      atMs: Math.round(first.startMs),
      freqHz,
      standard: hit.id,
      digits: hit.digits,
      text: `${hit.id.toUpperCase()}: ${hit.digits}`, // what the message list shows
      durationMs: Math.round(last.endMs - first.startMs),
    }));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    dirty = true;
  }

  function addSegment(seg) {
    const prev = chain[chain.length - 1];
    if (prev && seg.startMs - prev.endMs > GAP_MS) finishChain();
    else if (prev && prev.pure && seg.pure && seg.startMs - prev.endMs < MERGE_MS && Math.abs(Math.log(seg.freqHz / prev.freqHz)) < MERGE_TOL) {
      // The same tone cut in two by a click at its onset: one tone (two tones never share a frequency in a row).
      const keep = seg.durMs >= prev.durMs ? seg : prev;
      chain[chain.length - 1] = { startMs: Math.min(prev.startMs, seg.startMs), endMs: Math.max(prev.endMs, seg.endMs), durMs: 0, freqHz: keep.freqHz, pure: true };
      const m = chain[chain.length - 1];
      m.durMs = m.endMs - m.startMs;
      return;
    }
    chain.push(seg);
  }

  // ---- the audio chain ---------------------------------------------------
  function makeChain(rate) {
    const m = Math.max(1, Math.round(rate / TARGET_RATE));
    const pairs = m % 2 === 0;
    const firRate = pairs ? rate / 2 : rate;
    const fs = rate / m;
    return {
      rate, fs, pairs, m: pairs ? m / 2 : m,
      taps: lowPass(firRate),
      hist: new Float32Array(2 * FIR_TAPS),
      histAt: 0,
      half: 0,
      acc: 0,
      phase: 0,
      ring: new Float32Array(RING),
      n: 0, // decimated samples so far
      sinceHop: 0,
      lagMs: (pairs ? 500 / rate : 0) + MID * (1000 / firRate),
      cur: null, // open segment
      msPerDec: 1000 / fs,
    };
  }
  let c = makeChain(rateHz);

  function closeSegment(seg) {
    const { msPerDec } = c;
    if (seg.long) {
      addSegment({ startMs: seg.firstEndMs, endMs: seg.lastEndMs, durMs: seg.lastEndMs - seg.firstEndMs, freqHz: 0, pure: false });
      return;
    }
    // Edge frames (a window part noise) are tonal at the loose threshold but not at the segment's own:
    // keep the run whose tonality is within 3x the median + 0.002.
    const limit = 3 * seg.tons.slice().sort((x, y) => x - y)[seg.tons.length >> 1] + 0.002;
    let lo = 0;
    let hi = seg.tons.length - 1;
    while (lo < hi && seg.tons[lo] > limit) lo++;
    while (hi > lo && seg.tons[hi] > limit) hi--;
    if (hi - lo + 1 < MIN_FRAMES) return; // the junction of two tones, not a tone
    // The tone's frequency: the median of its frames' estimates (each within ~1 % of the tone).
    const freq = seg.fs.slice(lo, hi + 1).sort((x, y) => x - y)[(hi - lo) >> 1];
    const stepMs = (seg.lastEndMs - seg.firstEndMs) / Math.max(1, seg.tons.length - 1);
    const startMs = seg.firstEndMs + lo * stepMs - WIN * msPerDec;
    const endMs = seg.firstEndMs + hi * stepMs + HOP * msPerDec * 0.5;
    const tonality = seg.tons.slice(lo, hi + 1).sort((x, y) => x - y)[(hi - lo) >> 1];
    addSegment({ startMs, endMs, durMs: endMs - startMs, freqHz: freq, pure: tonality <= PURE_TONALITY });
  }

  function frame(tEndMs) {
    const { ring, n, fs } = c;
    // Least-squares fit of x[i] + x[i+2] = 2a x[i+1] over the window's triplets: exact for a sine
    // of any frequency (edges included), so the residual E measures only what is not one.
    let suv = 0;
    let svv = 0;
    let suu = 0;
    let p0 = ring[(n - WIN + 1) & RING_MASK];
    let p1 = ring[(n - WIN + 2) & RING_MASK];
    for (let i = n - WIN + 3; i <= n; i++) {
      const p2 = ring[i & RING_MASK];
      const u = p0 + p2;
      suv += p1 * u;
      svv += p1 * p1;
      suu += u * u;
      p0 = p1;
      p1 = p2;
    }
    let tonal = false;
    let f = 0;
    let ton = 1;
    if (svv > 1e-7 * WIN) {
      const a = suv / (2 * svv);
      if (a < 0.9995 && a > -0.9995) {
        const tonality = (suu - (suv * suv) / svv) / (4 * svv);
        f = (fs / (2 * Math.PI)) * Math.acos(a);
        ton = tonality;
        tonal = tonality < TONAL_MAX && f >= FREQ_LO && f <= FREQ_HI;
      }
    }
    const cur = c.cur;
    if (tonal) {
      if (cur) {
        const ref = cur.fSum / cur.frames;
        if (Math.abs(f - ref) / ref <= CONTINUITY) {
          cur.fSum += f;
          cur.frames += 1;
          if (!cur.long) { cur.tons.push(ton); cur.fs.push(f); }
          cur.lastEndN = n;
          cur.lastEndMs = tEndMs;
          if (!cur.long && tEndMs - cur.firstEndMs > MAX_SEG_MS) cur.long = true;
          return;
        }
        c.cur = null;
        closeSegment(cur);
      }
      c.cur = { fSum: f, frames: 1, firstEndN: n, lastEndN: n, firstEndMs: tEndMs, lastEndMs: tEndMs, long: false, tons: [ton], fs: [f] };
    } else if (cur) {
      c.cur = null;
      closeSegment(cur);
    }
  }

  return {
    process(block, blockRate, atMs) {
      const rate = blockRate > 0 && Number.isFinite(blockRate) ? blockRate : c.rate;
      if (rate !== c.rate) c = makeChain(rate);
      const t0 = Number.isFinite(atMs) ? atMs : now();
      const msPer = 1000 / rate;
      const { taps, hist, ring, pairs } = c;
      let { histAt, phase, half, acc } = c;
      let { n, sinceHop } = c;
      const m = c.m;
      for (let i = 0; i < block.length; i++) {
        let v = block[i];
        if (pairs) {
          if (half === 0) { acc = v; half = 1; continue; }
          v = (acc + v) * 0.5;
          half = 0;
        }
        hist[histAt] = v;
        hist[histAt + FIR_TAPS] = v;
        histAt = histAt + 1 === FIR_TAPS ? 0 : histAt + 1;
        if (++phase < m) continue;
        phase = 0;
        // hist[histAt ... histAt + FIR_TAPS) is the last FIR_TAPS inputs, oldest first.
        let s = taps[MID] * hist[histAt + MID];
        for (let k = 0; k < MID; k++) s += taps[k] * (hist[histAt + k] + hist[histAt + FIR_TAPS - 1 - k]);
        n += 1;
        ring[n & RING_MASK] = s;
        if (++sinceHop >= HOP) {
          sinceHop = 0;
          if (n >= WIN + 2) {
            c.n = n;
            frame(t0 + i * msPer - c.lagMs);
          }
        }
      }
      Object.assign(c, { histAt, phase, half, acc, n, sinceHop });
      const nowMs = t0 + block.length * msPer - c.lagMs;
      if (chain.length && !c.cur && nowMs - chain[chain.length - 1].endMs > END_MS) finishChain();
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
      if (next.standard !== undefined) {
        const s = SELCALL_IDS.includes(next.standard) ? next.standard : 'auto';
        if (s !== standard) {
          standard = s;
          chain = [];
        }
      }
    },
    reset() {
      c = makeChain(c.rate);
      chain = [];
      rows.length = 0;
      dropped = 0;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      chain = [];
      view = makeView();
    },
  };
}
