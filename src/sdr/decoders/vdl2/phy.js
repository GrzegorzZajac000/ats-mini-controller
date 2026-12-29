// Clean-room implementation of VDL Mode 2
// decoding, written from a specification built on ICAO Annex 10 Vol III and Doc 9776
// and textbooks. No GPL/LGPL decoder source was consulted.
// The D8PSK receiver. A low-pass that keeps the
// ±8.4 kHz occupied band plus the pull-in, burst detection by a rise
// over the noise floor, unique-word correlation on the differential
// products in both senses, whose coherent sum also gives the
// carrier rotation per symbol (Proakis: differential detection), then a
// decision-directed frequency loop and a Gardner timing loop through the
// burst. Symbols after the unique word go to the burst assembler.
import { UW_N, createBurstAssembler } from './burst.js';

export const SYMBOL_RATE = 10_500;
/** The receive low-pass (8.4 kHz occupied half-width plus ≥ 1.5 kHz of pull-in). */
export const LPF_CUTOFF_HZ = 8000;
export const LPF_TAPS = 61;
/** The power rise over the floor (6 dB) that opens the unique-word search. */
export const GATE_RISE = 4;
/** |Σ z·w| / √(16 Σ|z|²) over the unique word, and at most 2 of its 16 decisions wrong. */
export const UW_THRESHOLD = 0.8;
export const UW_MAX_ERRORS = 2;
/**
 * After the unique word the carrier is tracked coherently (a
 * second-order decision-directed loop: phase and frequency gains per unit
 * phase error) and n is the difference of successive absolute decisions;
 * the timing gain is in samples per unit Gardner error.
 */
export const PHASE_LOOP_GAIN = 0.08;
export const FREQ_LOOP_GAIN = 0.002;
export const TIMING_LOOP_GAIN = 0.02;
/** A burst whose symbols fall below 2× the floor this many times in a row has ended (or never was). */
export const FADE_SYMBOLS = 8;
const FLOOR_CHUNK = 1024;
const FLOOR_CHUNKS = 128;
const STEP = Math.PI / 4;

function lowPass(rateHz) {
  const taps = new Float32Array(LPF_TAPS);
  const c = (LPF_TAPS - 1) / 2;
  const fc = LPF_CUTOFF_HZ / rateHz;
  let sum = 0;
  for (let i = 0; i < LPF_TAPS; i++) {
    const x = i - c;
    const s = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
    taps[i] = s * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (LPF_TAPS - 1)));
    sum += taps[i];
  }
  for (let i = 0; i < LPF_TAPS; i++) taps[i] /= sum;
  return taps;
}

/** UW weights e^{−j n π/4} (sense +); the − sense uses their conjugates. */
const UW_C = Float64Array.from(UW_N, n => Math.cos(n * STEP));
const UW_S = Float64Array.from(UW_N, n => Math.sin(n * STEP));
/** The unique word's absolute phases in units of π/4 (0 3 5 1 1 2 0 4 5 4 6 3 1 6 5 0). */
const UW_ABS = (() => {
  let c = 0;
  return Int32Array.from(UW_N, n => (c = (c + n) % 8));
})();

/**
 * @param {{ rateHz: number, counts: object, onBurst: (b: { bits: Uint8Array, atIndex: number,
 *   sense: 1|-1, levelDb: number }) => void }} options
 * `counts` gets bursts, rsFixed, rsFail (the assembler's), syncs, headerFail.
 */
export function createDemod({ rateHz, counts, onBurst }) {
  const sps = rateHz / SYMBOL_RATE;
  const D = Math.max(1, Math.round(sps));
  const offs = Int32Array.from({ length: 16 }, (_, k) => Math.round(k * sps));
  const span = offs[15] + D + 2;
  const taps = lowPass(rateHz);
  // A doubled delay line (each sample written twice, L apart) keeps the
  // window contiguous; the taps are symmetric, so pairs share a multiply.
  const L = LPF_TAPS;
  const HALF = (L - 1) >> 1;
  const hr = new Float32Array(2 * L);
  const hi = new Float32Array(2 * L);
  let hpos = 0;

  // The filtered stream, its differential products and the power prefix sums.
  let cap = 1 << 15;
  let re = new Float32Array(cap);
  let im = new Float32Array(cap);
  let zr = new Float32Array(cap);
  let zi = new Float32Array(cap);
  let zm = new Float32Array(cap);
  let cum = new Float64Array(cap + 1);
  let len = 0;
  let base = 0; // absolute index of re[0]

  const floors = new Float64Array(FLOOR_CHUNKS).fill(Infinity);
  let floorAt = 0;
  let chunkSum = 0;
  let chunkN = 0;
  let floor = Infinity;

  let search = 0; // relative index of the next search start
  let burst = null;
  const assembler = createBurstAssembler(counts);

  function grow(need) {
    if (need <= cap) return;
    let next = cap;
    while (next < need) next *= 2;
    const g = (a, T) => { const b = new T(T === Float64Array ? next + 1 : next); b.set(a.subarray(0, T === Float64Array ? len + 1 : len)); return b; };
    re = g(re, Float32Array); im = g(im, Float32Array);
    zr = g(zr, Float32Array); zi = g(zi, Float32Array); zm = g(zm, Float32Array);
    cum = g(cum, Float64Array);
    cap = next;
  }

  function compact() {
    const keepFrom = Math.max(0, Math.min(search, burst ? Math.floor(burst.p) : search) - span - 4 * D);
    if (keepFrom < cap / 2) return;
    const n = len - keepFrom;
    re.copyWithin(0, keepFrom, len); im.copyWithin(0, keepFrom, len);
    zr.copyWithin(0, keepFrom, len); zi.copyWithin(0, keepFrom, len); zm.copyWithin(0, keepFrom, len);
    const c0 = cum[keepFrom];
    for (let i = 0; i <= n; i++) cum[i] = cum[keepFrom + i] - c0;
    len = n;
    base += keepFrom;
    search -= keepFrom;
    if (burst) burst.p -= keepFrom;
  }

  function append(I, Q) {
    grow(len + I.length);
    for (let i = 0; i < I.length; i++) {
      hr[hpos] = hr[hpos + L] = I[i];
      hi[hpos] = hi[hpos + L] = Q[i];
      hpos = hpos + 1 === L ? 0 : hpos + 1;
      // The window is hr[hpos … hpos + L − 1], oldest first.
      let a = taps[HALF] * hr[hpos + HALF];
      let b = taps[HALF] * hi[hpos + HALF];
      for (let t = 0, u = hpos, v = hpos + L - 1; t < HALF; t++, u++, v--) {
        a += taps[t] * (hr[u] + hr[v]);
        b += taps[t] * (hi[u] + hi[v]);
      }
      const j = len;
      re[j] = a;
      im[j] = b;
      const p = a * a + b * b;
      cum[j + 1] = cum[j] + p;
      if (j >= D) {
        const pr = re[j - D];
        const pi = im[j - D];
        const r = a * pr + b * pi;
        const q = b * pr - a * pi;
        zr[j] = r;
        zi[j] = q;
        zm[j] = r * r + q * q;
      } else {
        zr[j] = 0; zi[j] = 0; zm[j] = 0;
      }
      len += 1;
      chunkSum += p;
      if (++chunkN === FLOOR_CHUNK) {
        floors[floorAt] = chunkSum / FLOOR_CHUNK;
        floorAt = (floorAt + 1) % FLOOR_CHUNKS;
        let m = Infinity;
        for (let c = 0; c < FLOOR_CHUNKS; c++) if (floors[c] < m) m = floors[c];
        floor = m;
        chunkSum = 0;
        chunkN = 0;
      }
    }
  }

  /** |C+|, |C−| (normalised) and the complex sums at UW start t. */
  function metric(t, out) {
    let A = 0, B = 0, C = 0, E = 0, m = 0;
    for (let k = 0; k < 16; k++) {
      const j = t + offs[k];
      const r = zr[j];
      const q = zi[j];
      A += r * UW_C[k]; B += q * UW_S[k]; C += q * UW_C[k]; E += r * UW_S[k];
      m += zm[j];
    }
    out.pr = A + B; out.pi = C - E; // Σ z e^{−jnπ/4}
    out.mr = A - B; out.mi = C + E; // Σ z e^{+jnπ/4}
    // Cauchy–Schwarz: |Σ z w| ≤ √(16 Σ|z|²), so a few strong terms (the ramp) cannot pass for the word.
    const norm = Math.sqrt(16 * m);
    const plus = Math.hypot(out.pr, out.pi);
    const minus = Math.hypot(out.mr, out.mi);
    out.plus = norm > 0 ? plus / norm : 0;
    out.minus = norm > 0 ? minus / norm : 0;
    return Math.max(out.plus, out.minus);
  }

  function sample(p, sense, out) {
    const i = Math.floor(p);
    const f = p - i;
    out.r = re[i] + f * (re[i + 1] - re[i]);
    out.i = sense * (im[i] + f * (im[i + 1] - im[i]));
    return out;
  }

  const m0 = {}, m1 = {}, ys = { r: 0, i: 0 }, ms = { r: 0, i: 0 };
  const uwR = new Float64Array(16);
  const uwI = new Float64Array(16);

  function tryLock(t) {
    // The local peak within half a symbol, refined by a parabola.
    let best = t;
    let bestV = metric(t, m0);
    for (let u = t + 1; u <= t + (D >> 1) && u + span < len; u++) {
      const v = metric(u, m1);
      if (v > bestV) { best = u; bestV = v; }
    }
    const v = metric(best, m0);
    const sense = m0.plus >= m0.minus ? 1 : -1;
    const vm = best > D ? metric(best - 1, m1) : v;
    const vp = metric(best + 1, m1);
    const den = vm - 2 * v + vp;
    const frac = den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (vm - vp)) / den)) : 0;
    metric(best, m0);
    const theta = sense === 1 ? Math.atan2(m0.pi, m0.pr) : -Math.atan2(m0.mi, m0.mr);
    const t0 = best + frac;
    // The 16 decisions of the unique word, at most UW_MAX_ERRORS wrong.
    let wrong = 0;
    let prev = sample(t0 - sps, sense, { r: 0, i: 0 });
    let pw = 0;
    let cr = 0;
    let ci = 0;
    for (let k = 0; k < 16; k++) {
      const y = sample(t0 + k * sps, sense, { r: 0, i: 0 });
      const a = Math.atan2(y.i * prev.r - y.r * prev.i, y.r * prev.r + y.i * prev.i) - theta;
      const n = ((Math.round(a / STEP) % 8) + 8) % 8;
      if (n !== UW_N[k]) wrong += 1;
      pw += y.r * y.r + y.i * y.i;
      // The carrier: y e^{−j(c π/4 + θ k)}, its mean phasor and (below) its slope.
      const w = -(UW_ABS[k] * STEP + theta * k);
      const dr = y.r * Math.cos(w) - y.i * Math.sin(w);
      const di = y.r * Math.sin(w) + y.i * Math.cos(w);
      uwR[k] = dr;
      uwI[k] = di;
      cr += dr;
      ci += di;
      prev = y;
    }
    if (wrong > UW_MAX_ERRORS) return false;
    // Least-squares slope of the residual phase over the 16 symbols (k̄ = 7.5):
    // the differential estimate alone is √2·4 times noisier per symbol.
    const mean = Math.atan2(ci, cr);
    let num = 0;
    for (let k = 0; k < 16; k++) {
      const r = Math.atan2(uwI[k] * cr - uwR[k] * ci, uwR[k] * cr + uwI[k] * ci);
      num += (k - 7.5) * r;
    }
    const slope = num / 340; // Σ (k − 7.5)² = 340
    counts.syncs += 1;
    assembler.reset();
    burst = {
      p: t0 + 16 * sps, prevR: prev.r, prevI: prev.i, sense, atIndex: base + best, power: pw / 16, fade: 0, count: 0,
      // Loop state at UW symbol 16: its carrier phase, the rotation per symbol and its absolute decision.
      phase: mean + 7.5 * slope + theta * 15, omega: theta + slope, m: UW_ABS[15],
    };
    return true;
  }

  function runBurst() {
    const b = burst;
    while (b.p + 2 < len) {
      const y = sample(b.p, b.sense, ys);
      const yr = y.r;
      const yi = y.i;
      const pr = b.prevR;
      const pi = b.prevI;
      const psi = b.phase + b.omega;
      const a0 = Math.atan2(yi, yr) - psi;
      const a = a0 - 2 * Math.PI * Math.round(a0 / (2 * Math.PI));
      const k = Math.round(a / STEP);
      const err = a - k * STEP;
      b.phase = psi + PHASE_LOOP_GAIN * err;
      b.omega += FREQ_LOOP_GAIN * err;
      const m = ((k % 8) + 8) % 8;
      const n = (m - b.m + 8) % 8;
      b.m = m;
      const pw = yr * yr + yi * yi;
      b.power += 0.05 * (pw - b.power);
      // Gardner: e = Re{(y(k−1) − y(k)) · conj(y(k−½))}, normalised by the burst power.
      const mid = sample(b.p - sps / 2, b.sense, ms);
      const e = ((pr - yr) * mid.r + (pi - yi) * mid.i) / (b.power || 1);
      b.prevR = yr;
      b.prevI = yi;
      b.p += sps + TIMING_LOOP_GAIN * sps * Math.max(-1, Math.min(1, e));
      b.fade = pw < 2 * floor ? b.fade + 1 : 0;
      let r = assembler.push(n);
      if (r === 0 && b.fade >= FADE_SYMBOLS) r = assembler.fade(b.count + 1 - FADE_SYMBOLS);
      b.count += 1;
      if (r === 0) continue;
      if (r === 1) {
        counts.bursts += 1;
        onBurst({ bits: assembler.bits(), atIndex: b.atIndex, sense: b.sense, levelDb: 10 * Math.log10(b.power / (floor || 1)) });
        search = Math.floor(b.p);
      } else search = assembler.lengthMode || assembler.tl ? Math.floor(b.p) : Math.floor(b.atIndex - base) + 1;
      burst = null;
      return;
    }
  }

  function runSearch() {
    while (!burst && search + span + D < len) {
      const t = search;
      if (t < 2 * D) { search = 2 * D; continue; }
      const w0 = t - D;
      const w1 = t + span;
      const local = (cum[w1] - cum[w0]) / (w1 - w0);
      if (!(local > GATE_RISE * floor)) { search += 1; continue; }
      if (metric(t, m0) >= UW_THRESHOLD && tryLock(t)) return;
      search += 1;
    }
  }

  return {
    process(I, Q) {
      append(I, Q);
      for (;;) {
        if (burst) {
          runBurst();
          if (burst) break;
        } else {
          runSearch();
          if (!burst) break;
        }
      }
      compact();
    },
    /** The absolute index of the next sample to come (for stream time). */
    get end() { return base + len; },
    reset() {
      len = 0;
      base = 0;
      search = 0;
      burst = null;
      hr.fill(0); hi.fill(0); hpos = 0;
      floors.fill(Infinity); floor = Infinity; chunkSum = 0; chunkN = 0;
      cum[0] = 0;
      assembler.reset();
    },
  };
}
