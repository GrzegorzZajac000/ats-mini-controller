// Spectrum view math: frequency↔pixel mapping, axis ticks and the
// "Signals in view" peak finder. Pure functions (the canvases call them at
// paint time; the tests pin them). App code (not a port).

/** Bin center Hz for a display bin (bins run DC-centered after fftshift). */
export function binToFreq(bin, fftSize, sampleRate, centerHz) {
  return centerHz + ((bin - fftSize / 2) * sampleRate) / fftSize;
}

/** Display bin (float) for a frequency. */
export function freqToBin(freqHz, fftSize, sampleRate, centerHz) {
  return ((freqHz - centerHz) * fftSize) / sampleRate + fftSize / 2;
}

// The calibration peak search spans ±5 kHz around the reference: wide
// enough for an uncalibrated crystal (±100 ppm is ±17 kHz at 170 MHz —
// still outside; the dialog asks for a roughly tuned reference), narrow
// enough to skip the neighbour channel.
export const CALIBRATE_SEARCH_HZ = 5000;

/**
 * Peak Hz near a trusted reference (parabolic interpolation on the dB
 * peak, ~1/10 bin at 293 Hz RBW). Null when the reference falls outside
 * the frame — the dialog then asks to tune it into view.
 */
export function measureCarrierPeak(db, fftSize, sampleRate, centerHz, refHz, searchHz = CALIBRATE_SEARCH_HZ) {
  if (refHz < centerHz - sampleRate / 2 || refHz > centerHz + sampleRate / 2) return null;
  const binHz = sampleRate / fftSize;
  const halfBins = Math.max(1, Math.round(searchHz / binHz));
  const cBin = freqToBin(refHz, fftSize, sampleRate, centerHz);
  const lo = Math.max(1, Math.floor(cBin - halfBins));
  const hi = Math.min(db.length - 2, Math.ceil(cBin + halfBins));
  let best = lo;
  for (let b = lo + 1; b <= hi; b++) {
    if (db[b] > db[best]) best = b;
  }
  const a = db[best - 1];
  const b = db[best];
  const c = db[best + 1];
  const denom = a - 2 * b + c;
  const delta = denom !== 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / denom)) : 0;
  return binToFreq(best + delta, fftSize, sampleRate, centerHz);
}

/** Canvas x for a frequency inside the view [loHz, hiHz) over widthPx. */
export function freqToX(freqHz, loHz, hiHz, widthPx) {
  return ((freqHz - loHz) / (hiHz - loHz)) * widthPx;
}

/** Canvas y for a dB value inside [topDb, bottomDb] over heightPx. */
export function dbToY(db, topDb, bottomDb, heightPx) {
  return ((topDb - db) / (topDb - bottomDb)) * heightPx;
}

const NICE = [1, 2, 2.5, 5, 10];

/** A 1/2/2.5/5×10^n step near rawStep. */
export function niceStep(rawStep) {
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  for (const m of NICE) {
    if (m * mag >= rawStep) return m * mag;
  }
  return 10 * mag;
}

/**
 * Frequency-axis ticks (Hz) across the view, ~minGapPx apart (~55 px gaps). `labelPx`: the widest label as drawn (measured by the
 * caller, in the locale's form): ticks are then at least that plus 8 px
 * apart, so no two labels touch at any size, full screen included.
 * `edgePx`: no tick closer than that to either end (half a label: a label
 * there would have to be pushed inward over its neighbour).
 */
export function freqTicks(loHz, hiHz, widthPx, minGapPx = 54, { labelPx = 0, edgePx = 0 } = {}) {
  const gap = Math.max(minGapPx, labelPx > 0 ? labelPx + 8 : 0);
  const step = niceStep(((hiHz - loHz) * gap) / widthPx);
  const ticks = [];
  for (let f = Math.ceil(loHz / step) * step; f < hiHz; f += step) {
    const x = ((f - loHz) / (hiHz - loHz)) * widthPx;
    if (x >= edgePx && x <= widthPx - edgePx) ticks.push(Math.round(f));
  }
  return { ticks, step };
}

/** dB-axis ticks (whole dB) across the range, ~minGapPx apart. */
export function dbTicks(topDb, bottomDb, heightPx, minGapPx = 36) {
  const step = Math.max(5, Math.round(niceStep(((topDb - bottomDb) * minGapPx) / heightPx) / 5) * 5);
  const ticks = [];
  for (let db = Math.ceil(bottomDb / step) * step; db <= topDb; db += step) {
    ticks.push(db);
  }
  return { ticks, step };
}

/**
 * Waterfall time-axis labels: rowsPerSec rows advance one second.
 * `edgePx` drops the ticks closer than that to the top or the bottom edge:
 * a label centred on a tick there would be cut by the row (the clock
 * ruler has none at the very top, where the newest row is).
 */
export function timeTicks(rowsPerSec, heightPx, minGapPx = 96, { edgePx = 0 } = {}) {
  const pxPerSec = rowsPerSec;
  const stepSec = Math.max(1, Math.round(niceStep(minGapPx / pxPerSec)));
  const ticks = [];
  for (let px = 0, s = 0; px <= heightPx; px += stepSec * pxPerSec, s += stepSec) {
    const y = Math.round(px);
    if (y < edgePx || y > heightPx - edgePx) continue;
    ticks.push({ y, seconds: s });
  }
  return { ticks, stepSec };
}

/**
 * Noise floor of a bin window: the median, plus how far the 90th percentile
 * sits above it. The spread is what tells raw noise (about 5 dB between the
 * two) from a clean floor (about 0); a fixed margin over the lowest bin
 * listed dozens of noise peaks, and the lowest bin also moved with every
 * zoom. Sorting a copy of the window twice a second is cheap.
 */
export function estimateNoiseFloor(db, loBin = 0, hiBin = db.length - 1) {
  const lo = Math.max(0, Math.floor(loBin));
  const hi = Math.min(db.length - 1, Math.ceil(hiBin));
  if (!(hi >= lo)) return { floorDb: -Infinity, spreadDb: 0 };
  // A NaN bin (a failed FFT row) would sort last and pull the percentiles up.
  const sorted = Float32Array.from(Array.prototype.slice.call(db, lo, hi + 1).filter(v => !Number.isNaN(v))).sort();
  if (sorted.length === 0) return { floorDb: -Infinity, spreadDb: 0 };
  const at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
  const floorDb = at(0.5);
  return { floorDb, spreadDb: at(0.9) - floorDb };
}

/** The level a bin must exceed to count as a signal (findSignals' rule). */
function signalThresholdDb(floorDb, spreadDb, { minSnrDb = 10, spreadFactor = 2, spreadMarginDb = 4 } = {}) {
  return floorDb + Math.max(minSnrDb, spreadFactor * spreadDb + spreadMarginDb);
}

/**
 * Local maxima inside [loBin, hiBin] above the noise floor (estimated in
 * that window unless given) by max(minSnrDb, spreadFactor * spread +
 * spreadMarginDb), at least minSeparationBins apart (strongest wins crowded
 * neighborhoods), capped at maxCount. Returns [{ bin, db }] sorted by
 * frequency.
 */
export function findSignals(db, {
  loBin = 0,
  hiBin = db.length - 1,
  floorDb,
  spreadDb,
  minSnrDb = 10,
  spreadFactor = 2,
  spreadMarginDb = 4,
  minSeparationBins = 5,
  maxCount = 50,
} = {}) {
  const lo = Math.max(1, Math.ceil(loBin));
  const hi = Math.min(db.length - 2, Math.floor(hiBin));
  if (floorDb === undefined || spreadDb === undefined) {
    const est = estimateNoiseFloor(db, loBin, hiBin);
    if (floorDb === undefined) floorDb = est.floorDb;
    if (spreadDb === undefined) spreadDb = est.spreadDb;
  }
  const threshold = signalThresholdDb(floorDb, spreadDb, { minSnrDb, spreadFactor, spreadMarginDb });
  const peaks = [];
  for (let b = lo; b <= hi; b++) {
    if (db[b] > threshold && db[b] >= db[b - 1] && db[b] > db[b + 1]) {
      peaks.push({ bin: b, db: db[b] });
    }
  }
  peaks.sort((a, b) => b.db - a.db);
  const kept = [];
  for (const peak of peaks) {
    if (kept.length >= maxCount) break;
    if (kept.every(k => Math.abs(k.bin - peak.bin) >= minSeparationBins)) kept.push(peak);
  }
  kept.sort((a, b) => a.bin - b.bin);
  return kept;
}

// How far apart the finder's peaks may lie and still be one transmitter, by
// the active VFO's mode. A narrowband mode never folds two peaks (an HF
// broadcast grid is 5 kHz, an airband channel 8.33): only the bins of one
// peak. NFM folds the lines of a modulated carrier (Carson width, a tone's
// sidebands); WFM folds the many maxima of one ~200 kHz broadcast.
const MERGE_RULES = {
  nfm: { gapHz: 6500, spanHz: 16000, strict: false }, // Carson: 2 x (3 kHz deviation + 3 kHz audio) = 12 kHz (kept peaks at its edges up to ~6 kHz apart); 16 kHz = 5 kHz deviation + 3 kHz audio, below two 12.5 kHz neighbours' joint hull
  wfm: { gapHz: 25000, spanHz: 250000, strict: false },
};
const MERGE_DEFAULT = { gapHz: 1000, spanHz: 1000, strict: true };
const OCCUPIED_DROP_DB = 26;
const MERGE_REACH_BINS = 6; // findSignals' minSeparationBins (5) + 1

/**
 * One transmitter, one row. Folds peaks (sorted by bin) whose gap to the
 * group's last peak is within the mode's rule (strictly under 1 kHz for the
 * narrowband modes) while the group's hull stays inside its span cap.
 * Returns [{ bin, db, centreBin, loBin, hiBin, spanHz }] by frequency: `bin`
 * and `db` are the strongest peak; `centreBin` is the power-weighted centroid
 * of the occupied bins (within 26 dB of that peak, up to the rule's gap
 * beyond the hull), which is the carrier of a symmetric FM spectrum and does
 * not jump when the strongest line changes; `spanHz` is the occupied hull.
 */
export function mergePeaks(db, peaks, { rbwHz, mode, mergeHz, maxSpanHz }) {
  const rule = MERGE_RULES[mode] ?? MERGE_DEFAULT;
  const gapHz = mergeHz ?? rule.gapHz;
  const capHz = maxSpanHz ?? rule.spanHz;
  const near = hz => (rule.strict ? hz < gapHz : hz <= gapHz);
  const groups = [];
  for (const peak of peaks) {
    const group = groups[groups.length - 1];
    if (group
      && near((peak.bin - group.hiBin) * rbwHz)
      && (peak.bin - group.loBin + 1) * rbwHz <= capHz) {
      group.hiBin = peak.bin;
      if (peak.db > group.db) {
        group.bin = peak.bin;
        group.db = peak.db;
      }
    } else {
      groups.push({ bin: peak.bin, db: peak.db, loBin: peak.bin, hiBin: peak.bin });
    }
  }
  return groups.map((g, i) => {
    if (g.loBin === g.hiBin) return { ...g, centreBin: g.bin, spanHz: rbwHz };
    // The window reaches at most `gapHz` past the hull, never past the span
    // cap and never past the midpoint to the neighbouring group: a hull-capped
    // neighbour (the rest of the same broadcast) must not pull the centre or
    // stretch the span.
    const room = Math.max(0, Math.floor((capHz / rbwHz - (g.hiBin - g.loBin + 1)) / 2));
    // A line the finder dropped (peaks keep a minimum separation) lies within
    // that separation of a kept one, so one more bin is all the reach needed.
    const ext = Math.min(Math.ceil(gapHz / rbwHz), room, MERGE_REACH_BINS);
    const prev = groups[i - 1];
    const next = groups[i + 1];
    const from = Math.max(0, g.loBin - ext, prev ? Math.floor((prev.hiBin + g.loBin) / 2) + 1 : 0);
    const to = Math.min(db.length - 1, g.hiBin + ext, next ? Math.ceil((g.hiBin + next.loBin) / 2) - 1 : db.length - 1);
    const limit = g.db - OCCUPIED_DROP_DB;
    let lo = g.loBin;
    let hi = g.hiBin;
    let sum = 0;
    let weighted = 0;
    for (let b = from; b <= to; b++) {
      if (!(db[b] >= limit)) continue;
      const power = 10 ** ((db[b] - g.db) / 10);
      sum += power;
      weighted += power * b;
      if (b < lo) lo = b;
      if (b > hi) hi = b;
    }
    return { ...g, loBin: lo, hiBin: hi, centreBin: sum > 0 ? weighted / sum : g.bin, spanHz: (hi - lo + 1) * rbwHz };
  });
}

/**
 * The occupied width of the signal peaking at `peakBin`, in Hz: the run of
 * contiguous bins round it that stays at or above max(peak - dropDb, the
 * finder's threshold) (the -26 dB emission bandwidth), times the bin width,
 * at least one bin. A neighbour's skirt or the noise therefore ends the run
 * before it reaches the floor.
 */
export function occupiedWidthHz(db, peakBin, {
  floorDb,
  spreadDb,
  rbwHz,
  dropDb = 26,
  minSnrDb = 10,
  spreadFactor = 2,
  spreadMarginDb = 4,
}) {
  const peak = db[peakBin];
  if (!Number.isFinite(peak)) return rbwHz;
  const limit = Math.max(peak - dropDb, signalThresholdDb(floorDb, spreadDb, { minSnrDb, spreadFactor, spreadMarginDb }));
  let lo = peakBin;
  let hi = peakBin;
  while (lo > 0 && db[lo - 1] >= limit) lo--;
  while (hi < db.length - 1 && db[hi + 1] >= limit) hi++;
  return (hi - lo + 1) * rbwHz;
}

/** Integrate dB bins over a channel into one channel-power dBFS reading. */
export function channelPowerDb(db, fromBin, toBin) {
  const lo = Math.max(0, Math.floor(fromBin));
  const hi = Math.min(db.length - 1, Math.ceil(toBin));
  let sum = 0;
  for (let b = lo; b <= hi; b++) sum += 10 ** (db[b] / 10);
  return 10 * Math.log10(Math.max(sum, 1e-12));
}
