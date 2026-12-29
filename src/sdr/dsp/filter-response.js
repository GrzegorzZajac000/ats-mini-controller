// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// The measurement's pure maths: the band-power estimator
// one step runs on its I/Q block, the sweep grids, the early stop and the
// curve analysis that finds a passband's plateau and edges. No I/O; the
// orchestrator (src/sdr/device/filter-measurement.js) drives the stick.
//
// Relative imports with an explicit `.js` extension (src/sdr/errors.js).

import { FFT } from './fft.js';
import { hann } from './window-functions.js';

// --- Estimator (tunables) ----------------------------------------------------
// 16 Hann-windowed frames of 1024 samples; the window takes 21 bins on each
// side of DC, 42 in all. Bins |k| <= 4 stay out: the RTL2832U's DC
// estimation and cancellation may notch them. The window starts at bin 6,
// not 5 as the spec drew it (|f| 14.1 to 60.9 kHz at 2.4 MS/s): Hann's main
// lobe spans ±1 bin, so bin 5 carries a quarter of bin 4's amplitude, and a
// notch at |k| <= 4 moved the estimate by -0.05 ± 0.09 dB (60 seeds);
// from bin 6 it does not reach the window at all.
export const FFT_LEN = 1024;
export const FRAMES = 16;
export const WINDOW_BIN_LO = 6;
export const WINDOW_BIN_HI = 26;
// Narrowband spurs: a frame's power is the mean of its window bins, leaving
// out any bin above 8× the frame's median bin (+9 dB; plain noise exceeds
// that in 0.4 % of bins, a constant that cancels in relative dB). The
// spec's mean of the lowest 34 of 42 bins is biased whenever a spur takes
// bins out of the pool: a bin-centred tone fills 3 Hann bins, and the mean
// of the lowest 34 of the 39 noise bins left reads 0.58 dB high
// (order statistics of exponential bins; 0.54 ± 0.15 dB measured).
export const SPUR_REJECT_FACTOR = 8;
// Bursts: the step's power is the mean of the frames at most 2× the median
// frame (+3 dB). The spec's median of 16 frames keeps an order-statistic
// bias when frames are replaced by bursts: 3 of 16 frames 20 dB louder read
// 0.29 ± 0.20 dB high (60 seeds), 0.03 ± 0.10 dB with this rule, which also
// averages all the clean frames (repeatability 0.23 dB 1 sigma, 0.30 with
// the median).
export const BURST_REJECT_FACTOR = 2;
// A block is valid only when I and Q each take at least 2 byte values: a
// stalled transfer returns a constant buffer (one value). The spec asked
// for 3, but at the level target (rms 0.10, about 9 LSB per branch) a
// stopband 30 dB down is 0.3 LSB and rounds to two values in nearly every
// sample: 3 would turn real stopband blocks into transfer failures.
export const DISTINCT_MIN = 2;

// --- Grids ---------------------------------------------------------------
// The sweep stays above 100 kHz (the window never reaches negative IF) and
// ends at 11.1 MHz: the ADC samples at 28.8 MHz, so analog f and 28.8 MHz - f
// fold together, and above about 11 MHz the fold partner may sit in a wide
// filter's skirt. Edges found above 10.5 MHz count as open.
export const GRID_START_HZ = 100_000;
export const GRID_END_HZ = 11_100_000;
export const COARSE_STEP_HZ = 250_000;
export const FINE_STEP_HZ = 25_000;
export const VERIFY_PASSBAND_HZ = 600_000;
export const EDGE_OPEN_ABOVE_HZ = 10_500_000;
// Curve analysis resamples onto this uniform grid, so dense fine points
// near an edge do not outweigh the passband.
export const UNIFORM_GRID_HZ = 25_000;

// Early stop (family sweeps): at least 8 points, then the last 4 at least
// 15 dB below the running maximum, above its frequency, within 2 dB.
export const EARLY_STOP_MIN_POINTS = 8;
export const EARLY_STOP_TAIL = 4;
export const EARLY_STOP_DROP_DB = 15;
export const EARLY_STOP_SPAN_DB = 2;

// The edge fit: points between T - 3 and T + 2 dB, within 0.6 MHz of the
// bracket centre, at least 5 of them.
const FIT_BELOW_DB = 3;
const FIT_ABOVE_DB = 2;
const FIT_HALF_WIDTH_MHZ = 0.6;
const FIT_MIN_POINTS = 5;
// The floor subtraction never goes below 30 dB under the floor.
const FLOOR_CLAMP_DB = 30;

// The mean of the values at most factor × their median.
function rejectingMean(values, factor) {
  const limit = factor * median(values);
  let sum = 0;
  let count = 0;
  for (const v of values) {
    if (v <= limit) {
      sum += v;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

const ffts = new Map();
function fftFor(length) {
  let fft = ffts.get(length);
  if (!fft) {
    fft = FFT.ofLength(length);
    fft.setWindow(hann);
    ffts.set(length, fft);
  }
  return fft;
}

const median = values => {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Noise power in a narrow window around baseband DC (with the
 * window and the two robust means above). Input: interleaved u8 I/Q,
 * 2 × fftLen × frames bytes (the first that many are used). Resolves
 * { db, valid, clipFraction, rms }: valid is false for a short block, a
 * non-positive power, or an I or Q branch with fewer than DISTINCT_MIN
 * byte values (a stalled transfer returns a constant buffer); clipFraction
 * is the share of bytes at 0 or 255; rms the DC-removed magnitude. The
 * rejection rules' scale factors are constant, so they cancel in relative
 * dB.
 */
export function bandPower(u8, { frames = FRAMES, fftLen = FFT_LEN } = {}) {
  const need = 2 * fftLen * frames;
  if (!u8 || u8.length < need || frames < 1) {
    return { db: Number.NEGATIVE_INFINITY, valid: false, clipFraction: 0, rms: 0 };
  }
  const fft = fftFor(fftLen);
  const re = new Float32Array(fftLen);
  const im = new Float32Array(fftLen);
  const outRe = new Float32Array(fftLen);
  const outIm = new Float32Array(fftLen);
  const bins = [];
  for (let k = WINDOW_BIN_LO; k <= WINDOW_BIN_HI; k++) bins.push(k);
  for (let k = fftLen - WINDOW_BIN_HI; k <= fftLen - WINDOW_BIN_LO; k++) bins.push(k);
  const binPower = new Float64Array(bins.length);
  const framePower = [];

  const seenI = new Uint8Array(256);
  const seenQ = new Uint8Array(256);
  let clipped = 0;
  let sumI = 0;
  let sumQ = 0;
  let sumSq = 0;

  for (let frame = 0; frame < frames; frame++) {
    const base = frame * fftLen * 2;
    for (let n = 0; n < fftLen; n++) {
      const bi = u8[base + 2 * n];
      const bq = u8[base + 2 * n + 1];
      seenI[bi] = 1;
      seenQ[bq] = 1;
      if (bi === 0 || bi === 255) clipped++;
      if (bq === 0 || bq === 255) clipped++;
      const i = (bi - 127.5) / 128;
      const q = (bq - 127.5) / 128;
      re[n] = i;
      im[n] = q;
      sumI += i;
      sumQ += q;
      sumSq += i * i + q * q;
    }
    fft.transform(re, im, outRe, outIm);
    for (let b = 0; b < bins.length; b++) {
      const k = bins[b];
      binPower[b] = outRe[k] * outRe[k] + outIm[k] * outIm[k];
    }
    framePower.push(rejectingMean(Array.from(binPower), SPUR_REJECT_FACTOR));
  }

  const count = fftLen * frames;
  const meanI = sumI / count;
  const meanQ = sumQ / count;
  const rms = Math.sqrt(Math.max(0, sumSq / count - meanI * meanI - meanQ * meanQ));
  const distinct = seen => seen.reduce((a, b) => a + b, 0);
  const p = rejectingMean(framePower, BURST_REJECT_FACTOR);
  const valid = p > 0 && distinct(seenI) >= DISTINCT_MIN && distinct(seenQ) >= DISTINCT_MIN;
  return {
    db: p > 0 ? 10 * Math.log10(p) : Number.NEGATIVE_INFINITY,
    valid,
    clipFraction: clipped / (2 * count),
    rms,
  };
}

/** The coarse grid: 100 kHz to 11.1 MHz in 250 kHz steps (45 points) by default. */
export function coarseGrid({ stepHz = COARSE_STEP_HZ, startHz = GRID_START_HZ, endHz = GRID_END_HZ } = {}) {
  const out = [];
  for (let f = startHz; f <= endHz + 1e-6; f += stepHz) out.push(Math.round(f));
  return out;
}

/**
 * A fine grid around a coarse bracket [a, b], clamped to the
 * sweep range: 'family' spans a - margin to b + margin; a verification
 * also reaches 600 kHz into the passband, so the -1 dB point is covered
 * ('verifyHigh': from a - 600 kHz, 'verifyLow': to b + 600 kHz).
 */
export function fineGrid(a, b, {
  kind = 'family',
  stepHz = FINE_STEP_HZ,
  marginHz = COARSE_STEP_HZ,
  passbandHz = VERIFY_PASSBAND_HZ,
  minHz = GRID_START_HZ,
  maxHz = GRID_END_HZ,
} = {}) {
  let lo = a - marginHz;
  let hi = b + marginHz;
  if (kind === 'verifyHigh') lo = a - passbandHz;
  if (kind === 'verifyLow') hi = b + passbandHz;
  lo = Math.max(minHz, lo);
  hi = Math.min(maxHz, hi);
  const out = [];
  for (let f = lo; f <= hi + 1e-6; f += stepHz) out.push(Math.round(f));
  return out;
}

/**
 * True once a family sweep has reached its floor: at least 8
 * points, and the last 4 sit at least 15 dB below the running maximum,
 * above its frequency, and within 2 dB of each other. Points in sweep
 * (ascending frequency) order.
 */
export function shouldStopEarly(points) {
  if (!points || points.length < Math.max(EARLY_STOP_MIN_POINTS, EARLY_STOP_TAIL)) return false;
  let peak = points[0];
  for (const p of points) if (p.db > peak.db) peak = p;
  const tail = points.slice(-EARLY_STOP_TAIL);
  let lo = Number.POSITIVE_INFINITY;
  let hi = Number.NEGATIVE_INFINITY;
  for (const p of tail) {
    if (p.db > peak.db - EARLY_STOP_DROP_DB || p.fHz <= peak.fHz) return false;
    lo = Math.min(lo, p.db);
    hi = Math.max(hi, p.db);
  }
  return hi - lo <= EARLY_STOP_SPAN_DB;
}

/** 3-point running median, the two ends unchanged. */
export function runningMedian3(values) {
  const out = Float64Array.from(values);
  for (let j = 1; j < values.length - 1; j++) {
    const a = values[j - 1];
    const b = values[j];
    const c = values[j + 1];
    out[j] = Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  }
  return out;
}

/**
 * Points (sorted by frequency, no duplicates) linearly interpolated in dB
 * onto a uniform grid from the first point's frequency: { fHz, u }.
 */
export function resampleUniform(points, stepHz = UNIFORM_GRID_HZ) {
  if (points.length === 0) return { fHz: [], u: [] };
  const f0 = points[0].fHz;
  const fN = points.at(-1).fHz;
  const count = Math.floor((fN - f0) / stepHz + 1e-9) + 1;
  const fHz = new Float64Array(count);
  const u = new Float64Array(count);
  let k = 0;
  for (let j = 0; j < count; j++) {
    const f = f0 + j * stepHz;
    while (k < points.length - 2 && points[k + 1].fHz < f) k++;
    const a = points[k];
    const b = points[Math.min(k + 1, points.length - 1)];
    const t = b.fHz === a.fHz ? 0 : Math.min(1, Math.max(0, (f - a.fHz) / (b.fHz - a.fHz)));
    fHz[j] = f;
    u[j] = a.db + (b.db - a.db) * t;
  }
  return { fHz, u };
}

function prepare(points, floorDb, floorReliable) {
  const sorted = [...points]
    .filter(p => Number.isFinite(p?.fHz) && Number.isFinite(p?.db))
    .sort((a, b) => a.fHz - b.fHz);
  const merged = [];
  for (const p of sorted) {
    const last = merged.at(-1);
    if (last && last.fHz === p.fHz) {
      last.sum += p.db;
      last.n += 1;
      last.db = last.sum / last.n;
    } else {
      merged.push({ fHz: p.fHz, db: p.db, sum: p.db, n: 1 });
    }
  }
  const subtract = floorReliable && Number.isFinite(floorDb);
  const floorLin = subtract ? 10 ** (floorDb / 10) : 0;
  const minLin = subtract ? 10 ** ((floorDb - FLOOR_CLAMP_DB) / 10) : 0;
  return merged.map(({ fHz, db }) => ({
    fHz,
    db: subtract ? 10 * Math.log10(Math.max(10 ** (db / 10) - floorLin, minLin)) : db,
  }));
}

// Least squares db = c0 + c1 x + c2 x² (x in MHz). Null when singular.
function quadFit(xs, ys) {
  let s0 = 0; let s1 = 0; let s2 = 0; let s3 = 0; let s4 = 0;
  let t0 = 0; let t1 = 0; let t2 = 0;
  for (let i = 0; i < xs.length; i++) {
    const x = xs[i];
    const y = ys[i];
    const x2 = x * x;
    s0 += 1; s1 += x; s2 += x2; s3 += x2 * x; s4 += x2 * x2;
    t0 += y; t1 += x * y; t2 += x2 * y;
  }
  // Cramer's rule on the 3x3 normal equations.
  const det3 = (a, b, c, d, e, f, g, h, i) => a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  const det = det3(s0, s1, s2, s1, s2, s3, s2, s3, s4);
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [
    det3(t0, s1, s2, t1, s2, s3, t2, s3, s4) / det,
    det3(s0, t0, s2, s1, t1, s3, s2, t2, s4) / det,
    det3(s0, s1, t0, s1, s2, t1, s2, s3, t2) / det,
  ];
}

// The T crossing between uniform grid points j and j + 1 of s.
function crossing(grid, s, j, level) {
  const a = s[j];
  const b = s[j + 1];
  if (a === b) return Number.NaN;
  return grid[j] + ((level - a) / (b - a)) * (grid[j + 1] - grid[j]);
}

function fitEdge(pts, centreHz, level, side, linearHz) {
  const xs = [];
  const ys = [];
  for (const p of pts) {
    const x = (p.fHz - centreHz) / 1e6;
    if (Math.abs(x) <= FIT_HALF_WIDTH_MHZ && p.db >= level - FIT_BELOW_DB && p.db <= level + FIT_ABOVE_DB) {
      xs.push(x);
      ys.push(p.db);
    }
  }
  if (xs.length < FIT_MIN_POINTS) return null;
  const c = quadFit(xs, ys);
  if (!c) return null;
  const [c0, c1, c2] = c;
  const roots = [];
  if (Math.abs(c2) < 1e-9) {
    if (Math.abs(c1) > 1e-12) roots.push((level - c0) / c1);
  } else {
    const disc = c1 * c1 - 4 * c2 * (c0 - level);
    if (disc >= 0) {
      const sq = Math.sqrt(disc);
      roots.push((-c1 + sq) / (2 * c2), (-c1 - sq) / (2 * c2));
    }
  }
  const xLin = (linearHz - centreHz) / 1e6;
  let best = null;
  for (const x of roots) {
    if (!Number.isFinite(x) || Math.abs(x) > FIT_HALF_WIDTH_MHZ) continue;
    const slope = c1 + 2 * c2 * x;
    if (side === 'low' ? slope <= 0 : slope >= 0) continue;
    if (best === null || Math.abs(x - xLin) < Math.abs(best - xLin)) best = x;
  }
  return best === null ? null : centreHz + best * 1e6;
}

// The original points enclosing a frequency (the coarse bracket a fine
// sweep refines).
function enclosing(pts, fHz) {
  let a = pts[0].fHz;
  let b = pts.at(-1).fHz;
  for (const p of pts) {
    if (p.fHz <= fHz) a = p.fHz;
    if (p.fHz > fHz) { b = p.fHz; break; }
  }
  return { a, b: Math.max(a, b) };
}

/**
 * A swept response's plateau and edges. points: [{ fHz, db }]
 * in any order (merged coarse + fine points are fine; duplicates average).
 * floorDb: the run's floor (subtracted in linear power when floorReliable;
 * without one the curve's own minimum stands in for rangeDb). levels: the
 * edge depths wanted, [3] or [3, 1] (verification).
 *
 * Resolves { ok, plateauDb, rangeDb, lowHz, highHz, lowOpen, highOpen,
 * lowMethod, highMethod, low1Hz, high1Hz, lowBracket, highBracket,
 * centreHz }: edges at 1 kHz; an open side reports the grid limit (the
 * first point, or EDGE_OPEN_ABOVE_HZ on the high side), which understates
 * the width (the safe direction for "passband at least W"). The brackets
 * are the original points around each -3 dB crossing.
 */
export function analyseCurve(points, {
  floorDb = null,
  floorReliable = false,
  levels = [3],
  openAboveHz = EDGE_OPEN_ABOVE_HZ,
  stepHz = UNIFORM_GRID_HZ,
} = {}) {
  const pts = prepare(points ?? [], floorDb, floorReliable);
  if (pts.length < 3) return { ok: false };
  const { fHz: grid, u } = resampleUniform(pts, stepHz);
  // The 3-point median runs on the measured points, then joins u on the
  // uniform grid. The spec ran it on the resampled u, where one coarse
  // point spans 20 grid points and a median of 3 cannot remove it: a
  // single +6 dB coarse point next to the edge took the plateau 1.9 dB up
  // and the edge 760 kHz out in the fixture (tests/unit/sdrTunerFilterMath).
  const smoothed = runningMedian3(pts.map(p => p.db));
  const { u: s } = resampleUniform(pts.map((p, i) => ({ fHz: p.fHz, db: smoothed[i] })), stepHz);
  let maxS = Number.NEGATIVE_INFINITY;
  let minU = Number.POSITIVE_INFINITY;
  for (let j = 0; j < s.length; j++) {
    maxS = Math.max(maxS, s[j]);
    minU = Math.min(minU, u[j]);
  }
  const top = [];
  for (let j = 0; j < s.length; j++) if (s[j] >= maxS - 1) top.push(u[j]);
  const plateauDb = median(top);
  const rangeDb = plateauDb - (Number.isFinite(floorDb) ? floorDb : minU);
  const T = plateauDb - 3;

  const band = [];
  for (let j = 0; j < s.length; j++) if (s[j] >= T) band.push(j);
  const start = band[(band.length - 1) >> 1];
  const lowLimit = grid[0];
  const highLimit = Math.min(grid.at(-1), openAboveHz);

  const walk = (level, dir, from = start) => {
    let j = from;
    while (j + dir >= 0 && j + dir < s.length && s[j + dir] >= level) j += dir;
    if (j + dir < 0 || j + dir >= s.length) return null;
    // The crossing lies between j (inside) and j + dir (outside).
    const lo = dir < 0 ? j - 1 : j;
    return { lo, hz: crossing(grid, s, lo, level) };
  };

  const edge = (dir, level) => {
    const side = dir < 0 ? 'low' : 'high';
    const found = walk(level, dir);
    if (!found) return { hz: dir < 0 ? lowLimit : highLimit, open: true, method: 'open', bracket: null, linear: null };
    const centreHz = (grid[found.lo] + grid[found.lo + 1]) / 2;
    let hz = null;
    let method = null;
    if (level === T) {
      const fitted = fitEdge(pts, centreHz, level, side, found.hz);
      if (fitted !== null) { hz = fitted; method = 'fit'; }
    }
    if (hz === null && Number.isFinite(found.hz)) { hz = found.hz; method = 'interp'; }
    if (hz === null) { hz = centreHz; method = 'coarse'; }
    const linear = Number.isFinite(found.hz) ? found.hz : centreHz;
    return { hz, open: false, method, bracket: enclosing(pts, linear), linear };
  };

  const low = edge(-1, T);
  const high = edge(1, T);
  if (!high.open && high.hz > openAboveHz) {
    high.open = true;
    high.hz = openAboveHz;
    high.method = 'open';
  }
  const result = {
    ok: true,
    plateauDb,
    rangeDb,
    lowHz: Math.round(low.hz / 1000) * 1000,
    highHz: Math.round(high.hz / 1000) * 1000,
    lowOpen: low.open,
    highOpen: high.open,
    lowMethod: low.method,
    highMethod: high.method,
    lowBracket: low.bracket,
    highBracket: high.bracket,
    low1Hz: null,
    high1Hz: null,
    centreHz: grid[start],
  };
  if (levels.includes(1)) {
    const T1 = plateauDb - 1;
    // Outward from the passband point nearest the -3 dB walk's start that
    // is itself within 1 dB (a dip at the centre must not end the walk).
    let from1 = start;
    if (s[from1] < T1) {
      let best = -1;
      for (let j = 0; j < s.length; j++) {
        if (s[j] >= T1 && (best < 0 || Math.abs(j - start) < Math.abs(best - start))) best = j;
      }
      from1 = best < 0 ? start : best;
    }
    const low1 = walk(T1, -1, from1);
    const high1 = walk(T1, 1, from1);
    const l1 = low1 && Number.isFinite(low1.hz) ? low1.hz : lowLimit;
    let h1 = high1 && Number.isFinite(high1.hz) ? high1.hz : highLimit;
    if (h1 > openAboveHz) h1 = openAboveHz;
    result.low1Hz = Math.round(l1 / 1000) * 1000;
    result.high1Hz = Math.round(h1 / 1000) * 1000;
  }
  return result;
}
