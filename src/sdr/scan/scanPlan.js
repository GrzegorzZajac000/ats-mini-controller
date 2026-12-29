// App code (not a port).
//
// What a scan watches and from where. buildChannels() turns the Scanner
// tab's source (a range, the bookmarks marked for scans, or a typed list)
// into channels; planWindows() lays capture windows over them. The capture
// already holds ~2 MHz, so one FFT measures every channel of a window at
// once and the stick retunes ("hops") only when the channels do not fit in
// one window (the prototype's retune per channel would take 13 s to
// sweep 2 m at 12.5 kHz).
//
// Pure: no service, no stick, no clock. Imported only by the scan engine's
// callers in the lazy engine chunk.

import { DEFAULT_STEP_HZ, MAX_TUNE_HZ, MIN_TUNE_HZ, STEP_OPTIONS_HZ, bandwidthForMode } from '../tuning.js';
import { DC_GUARD_BINS, MIN_BINS_PER_CHANNEL, SCAN_FFT_MAX, fftFitsFrame, scanFftSize } from './channelPower.js';

export const MAX_SCAN_CHANNELS = 2000;
// Of the effective rate: the edges of the capture roll off in the
// decimation and anti-alias filters (and, at the top rates, the tuner's IF
// filter), so channels stay inside the middle of it. Measured on the real
// stick (R820T), 2026-10-16: a carrier
// at ±1.02 MHz of 2.4 MS/s (the old 0.85) read 2.3–3.3 dB low; the −1 dB
// points sat at ±0.88–0.93 MHz at 2.4 MS/s (0.73–0.78 of the rate) and
// ±0.80 MHz at 2.048 MS/s (0.78), so up to 2.4 MS/s the share is 0.75. At
// 3.2 MS/s the default IF filter (Auto never narrows) is −4 dB at ±1.2 MHz
// and −20 dB at ±1.5 MHz: 0.65 (±1.04 MHz). Between the two measured rates
// the share falls linearly: the usable half width then grows from 0.90 to
// 1.04 MHz, as the fixed-Hz IF filter takes over from the rate-relative
// roll-off; a step down to 0.65 at 2.56 MS/s would throw away 0.1 of a
// capture nothing measured as bad. Lower effective rates (decimation) keep
// 0.75: the decimator's own roll-off was not measured, so no wider share
// is claimed for it. Hop windows sit on the first window's bin grid
// (layWindows); the R820T PLL lands up to ~55 Hz low of each asked
// frequency (its sigma-delta divider is floored), a fraction of a scanner
// bin, which the grid and channelBins' edge snap tolerate (a jittered
// test sweep: no miss).
export const SCAN_USABLE_FRACTION = 0.75;
export const SCAN_USABLE_FRACTION_AT_MAX_RATE = 0.65;
const USABLE_FLAT_TO_HZ = 2_400_000;
const USABLE_MEASURED_MAX_HZ = 3_200_000;

/** The usable share of an effective rate (Hz): SCAN_USABLE_FRACTION up to 2.4 MS/s, linear down to 0.65 at 3.2 MS/s, 0.65 beyond. */
export function scanUsableFraction(rateHz) {
  if (!(rateHz > USABLE_FLAT_TO_HZ)) return SCAN_USABLE_FRACTION;
  const t = Math.min(1, (rateHz - USABLE_FLAT_TO_HZ) / (USABLE_MEASURED_MAX_HZ - USABLE_FLAT_TO_HZ));
  return SCAN_USABLE_FRACTION + (SCAN_USABLE_FRACTION_AT_MAX_RATE - SCAN_USABLE_FRACTION) * t;
}
// No channel this close to a window centre: the DC remover sits there, and
// the stick's own DC spike with it. A floor: the engine counts DC_MASK_BINS
// bins either side of DC as the floor, so the guard a plan uses is at least
// DC_GUARD_BINS (the mask and two bins) at the plan's FFT size (5.86 kHz
// with 2048 points at 2.4 MS/s), or a channel the planner allowed sits
// under the mask or reads low beside it.
export const SCAN_DC_GUARD_HZ = 2_000;

// Window maths in Hz: a float tolerance, far below any real spacing.
const EPS_HZ = 1e-6;

/**
 * @typedef {{ key: string, freqHz: number, mode: string|null, bandwidthHz: number|null,
 *   label: string|null, bookmarkId: string|null, widthHz: number }} ScanChannel
 * `mode` and `bandwidthHz` are what a hold applies to the scan VFO (null:
 * keep the VFO's own). `widthHz` is the width the scanner MEASURES across:
 * the channel's bandwidth, else its mode's default (a bookmark), else the
 * step (a range or a typed list), so neighbouring range channels never
 * share a bin.
 */

export const channelKey = freqHz => String(Math.round(freqHz));

// A channel the source can tune: inside its range (the RTL stick's
// MIN_TUNE_HZ … MAX_TUNE_HZ unless the caller names the source's own), and
// never 0 Hz.
const tunableIn = ({ minHz = MIN_TUNE_HZ, maxHz = MAX_TUNE_HZ } = {}) => hz => Number.isFinite(hz) && hz > 0 && hz >= minHz && hz <= maxHz;
const positiveOrNull = hz => (Number.isFinite(hz) && hz > 0 ? Math.round(hz) : null);

function channel(freqHz, { mode = null, bandwidthHz = null, label = null, bookmarkId = null, widthHz }) {
  const hz = Math.round(freqHz);
  return { key: channelKey(hz), freqHz: hz, mode, bandwidthHz, label, bookmarkId, widthHz };
}

// Sorted by frequency, the first entry of a key kept (a list's own order
// decides which of two equal frequencies wins).
function finish(list) {
  const seen = new Set();
  const channels = [];
  for (const ch of list) {
    if (seen.has(ch.key)) continue;
    seen.add(ch.key);
    channels.push(ch);
  }
  channels.sort((a, b) => a.freqHz - b.freqHz);
  if (channels.length === 0) return { channels: [], error: 'empty', count: 0 };
  if (channels.length > MAX_SCAN_CHANNELS) return { channels: [], error: 'tooMany', count: channels.length };
  return { channels, error: null, count: channels.length };
}

const INVALID = Object.freeze({ channels: [], error: 'invalid', count: 0 });

/**
 * scanner = settings.scanner; sorted by frequency, one per key.
 * `range` is the tunable range in display Hz ({ minHz, maxHz }; the RTL
 * stick's by default): a span outside it is 'invalid', bookmarks and list
 * entries outside it are left out.
 * @returns {{ channels: ScanChannel[], error: null|'invalid'|'empty'|'tooMany', count: number }}
 *   `count` is the number of channels, or the would-be number on 'tooMany'.
 */
export function buildChannels(scanner, bookmarks, range) {
  const isTunable = tunableIn(range ?? undefined);
  if (!scanner || typeof scanner !== 'object') return { ...INVALID };
  const stepOk = STEP_OPTIONS_HZ.includes(scanner.stepHz);
  if (scanner.source === 'range') {
    const { fromHz, toHz, stepHz } = scanner;
    if (!stepOk || !isTunable(fromHz) || !isTunable(toHz) || toHz < fromHz) return { ...INVALID };
    // Inclusive of toHz when it sits on the grid; the epsilon keeps 144 →
    // 146 MHz at 12.5 kHz at 161 channels whatever the float division says.
    const count = Math.floor((toHz - fromHz) / stepHz + 1e-9) + 1;
    if (count > MAX_SCAN_CHANNELS) return { channels: [], error: 'tooMany', count };
    const channels = [];
    for (let k = 0; k < count; k++) channels.push(channel(fromHz + k * stepHz, { widthHz: stepHz }));
    return { channels, error: null, count };
  }
  const fallbackWidth = stepOk ? scanner.stepHz : DEFAULT_STEP_HZ;
  if (scanner.source === 'bookmarks') {
    const group = typeof scanner.group === 'string' && scanner.group !== '' ? scanner.group : null;
    const list = (Array.isArray(bookmarks) ? bookmarks : [])
      // A scene is a whole receiver state, never a channel.
      .filter(b => b && b.kind !== 'scene' && b.includeInScan !== false && isTunable(b.freqHz))
      .filter(b => group === null || b.group === group)
      .map(b => {
        const mode = typeof b.mode === 'string' && b.mode !== '' ? b.mode : null;
        const bandwidthHz = positiveOrNull(b.bandwidthHz);
        const widthHz = bandwidthHz ?? (mode ? bandwidthForMode(mode).defaultHz : fallbackWidth);
        return channel(b.freqHz, {
          mode,
          bandwidthHz,
          label: typeof b.name === 'string' && b.name !== '' ? b.name : null,
          bookmarkId: typeof b.id === 'string' ? b.id : null,
          widthHz,
        });
      });
    return finish(list);
  }
  if (scanner.source === 'list') {
    const list = (Array.isArray(scanner.list) ? scanner.list : [])
      .filter(entry => entry && isTunable(entry.freqHz))
      .map(entry => {
        const bandwidthHz = positiveOrNull(entry.bandwidthHz);
        return channel(entry.freqHz, { bandwidthHz, widthHz: bandwidthHz ?? fallbackWidth });
      });
    return finish(list);
  }
  return { ...INVALID };
}

const halfWidth = ch => (Number.isFinite(ch.widthHz) ? ch.widthHz : Number.isFinite(ch.bandwidthHz) ? ch.bandwidthHz : 0) / 2;

// Every channel ± its half width inside centre ± half, none on the DC guard.
function fitsAt(channels, from, to, centreHz, half, guard) {
  for (let k = from; k < to; k++) {
    const offset = Math.abs(channels[k].freqHz - centreHz);
    if (offset + halfWidth(channels[k]) > half + EPS_HZ) return false;
    if (offset < guard) return false;
  }
  return true;
}

/**
 * The centre for channels[from, to), or NaN when none works: a point every
 * channel ± its half width fits around and no channel sits within the
 * guard of. Candidates are the gap midpoints (clamped into the allowed
 * span) and one point beyond each end, so if any centre exists one of these
 * is it; the one nearest the middle of the span wins (ties: the lower).
 */
function pickCentre(channels, from, to, half, guard) {
  let low = Infinity;
  let high = -Infinity;
  for (let k = from; k < to; k++) {
    const hw = halfWidth(channels[k]);
    low = Math.min(low, channels[k].freqHz - hw);
    high = Math.max(high, channels[k].freqHz + hw);
  }
  // The centres that keep every channel inside the usable span.
  const a = high - half;
  const b = low + half;
  if (a > b + EPS_HZ) return Number.NaN;
  const middle = (low + high) / 2;
  const clamp = hz => Math.min(b, Math.max(a, hz));
  let best = Number.NaN;
  const consider = (hz, below, above) => {
    if (below !== null && hz - below < guard) return;
    if (above !== null && above - hz < guard) return;
    if (Number.isNaN(best) || Math.abs(hz - middle) < Math.abs(best - middle)
      || (Math.abs(hz - middle) === Math.abs(best - middle) && hz < best)) best = hz;
  };
  for (let k = from; k + 1 < to; k++) {
    const below = channels[k].freqHz;
    const above = channels[k + 1].freqHz;
    consider(clamp((below + above) / 2), below, above);
  }
  // Beyond the ends: far enough that the end channel's passband clears DC
  // when there is room, else just the guard.
  const first = channels[from];
  const last = channels[to - 1];
  consider(clamp(first.freqHz - halfWidth(first) - guard), null, first.freqHz);
  consider(clamp(last.freqHz + halfWidth(last) + guard), last.freqHz, null);
  return best;
}

/**
 * pickCentre on a bin grid: a point of originHz + n × stepHz (n an integer)
 * at which every channel of channels[from, to) ± its half width fits and
 * none sits within the guard, or NaN. pickCentre's own candidates (the gap
 * midpoints, one point beyond each end) are moved to the nearest grid point
 * inside the allowed interval that holds them, so its preferences stay (the
 * end channel's passband off DC); when none of them has a grid point, the
 * grid point nearest the middle of any allowed interval (exact: it walks
 * the usable span minus each channel's guard). The one nearest the middle
 * of the span wins (ties: the lower).
 */
function pickCentreOnGrid(channels, from, to, half, guard, { originHz, stepHz }) {
  let low = Infinity;
  let high = -Infinity;
  for (let k = from; k < to; k++) {
    const hw = halfWidth(channels[k]);
    low = Math.min(low, channels[k].freqHz - hw);
    high = Math.max(high, channels[k].freqHz + hw);
  }
  const a = high - half - EPS_HZ;
  const b = low + half + EPS_HZ;
  if (a > b) return Number.NaN;
  const middle = (low + high) / 2;
  // Channels are sorted: their guards cut [a, b] into allowed intervals, in order.
  const intervals = [];
  let start = a;
  for (let k = from; k < to && start <= b; k++) {
    const hz = channels[k].freqHz;
    if (Math.min(b, hz - guard) >= start) intervals.push([start, Math.min(b, hz - guard)]);
    start = Math.max(start, hz + guard);
  }
  if (start <= b) intervals.push([start, b]);
  // A whole Hz, as the stick is tuned (the service rounds a hop's centre):
  // off the grid by at most 0.5 Hz, a few thousandths of a bin.
  const onGrid = ([lo, hi], targetHz) => {
    const nLo = Math.ceil((lo - originHz) / stepHz - 1e-9);
    const nHi = Math.floor((hi - originHz) / stepHz + 1e-9);
    if (nLo > nHi) return Number.NaN;
    const hz = originHz + Math.min(nHi, Math.max(nLo, Math.round((targetHz - originHz) / stepHz))) * stepHz;
    for (const whole of [Math.round(hz), Math.ceil(hz), Math.floor(hz)]) if (whole >= lo && whole <= hi) return whole;
    return Number.NaN;
  };
  let best = Number.NaN;
  const consider = hz => {
    if (Number.isNaN(hz)) return;
    if (Number.isNaN(best) || Math.abs(hz - middle) < Math.abs(best - middle)
      || (Math.abs(hz - middle) === Math.abs(best - middle) && hz < best)) best = hz;
  };
  const clamp = hz => Math.min(b, Math.max(a, hz));
  const candidates = [];
  for (let k = from; k + 1 < to; k++) candidates.push(clamp((channels[k].freqHz + channels[k + 1].freqHz) / 2));
  const first = channels[from];
  const last = channels[to - 1];
  candidates.push(clamp(first.freqHz - halfWidth(first) - guard), clamp(last.freqHz + halfWidth(last) + guard));
  // Intervals are sorted and disjoint: the last one starting at or below hz.
  const holding = hz => {
    let lo = 0;
    let hi = intervals.length - 1;
    while (lo < hi) {
      const m = (lo + hi + 1) >> 1;
      if (intervals[m][0] <= hz) lo = m;
      else hi = m - 1;
    }
    const interval = intervals[lo];
    return interval && hz >= interval[0] && hz <= interval[1] ? interval : null;
  };
  for (const hz of candidates) {
    const inside = holding(hz);
    if (inside) consider(onGrid(inside, hz));
  }
  if (Number.isNaN(best)) for (const interval of intervals) consider(onGrid(interval, middle));
  return best;
}

// Whether a channel `widthHz` wide spans MIN_BINS_PER_CHANNEL bins of the
// scanner's FFT at this rate (the engine's size rule, scanFftSize). Not
// monotonic in the rate: 100 Hz, e.g., fits from 163.84 to 409.6 kS/s
// (8192 points), not at 150 or 450 kS/s, and again at 96 kS/s (2048 points)
// or 31.25 kS/s (1024), because the largest FFT one frame holds steps down
// with the rate. Hence the refusal names a rate the stick offers.
const fitsBins = (rateHz, widthHz) => !(widthHz > 0)
  || widthHz >= (MIN_BINS_PER_CHANNEL * rateHz) / scanFftSize(rateHz, widthHz);

/**
 * One window at captureCentreHz (recentre: false) when every channel ± its
 * half width fits captureCentre ± rate × usable / 2 and none sits within
 * the DC guard; else greedy windows by frequency, each centre between two
 * channels. hops = more than one window (the display pauses); recentre
 * = the first window is not the current capture (one quiet move at Start,
 * then none for a one-window plan). The guard is dcGuardHz or DC_GUARD_BINS
 * bins at the plan's FFT size, whichever is wider.
 *
 * `fftSize` is the scanner FFT the plan is laid out for (the engine uses
 * it): the smallest that gives the narrowest channel its bins, or a larger
 * power of two up to the 8192 cap (and one frame of samples) when finer bins
 * (a narrower guard) lay it out in fewer windows: every size is tried, the
 * fewest windows win, the smaller size on a tie. 2 m at 25 kHz at 2.4 MS/s
 * is one window at 2048 points and two at 1024.
 *
 * Refused ({ ok: false, reason: 'stepTooFine', suggestRate }) when the
 * narrowest channel spans fewer than MIN_BINS_PER_CHANNEL bins of the
 * scanner's FFT at this rate (capped at 8192 points). `suggestRate` is the
 * highest of `candidateRates` (the effective rates the stick offers, Hz) at
 * which the plan does fit, or null: then only a wider step helps.
 *
 * `fixedCentreHz` (a recording: its capture never moves): one
 * window at that centre or none. Every channel ± its half width must fit
 * the usable band round it, else { ok: false, reason: 'outsideRecording' }.
 * No DC guard is kept there: nothing can move the channel at the file's
 * centre off DC, so it is measured with its DC bins masked (the window
 * floor, channelPower.js) rather than refusing the whole range.
 * @returns {{ ok: true, hops: boolean, recentre: boolean, windows: { centreHz: number, from: number, to: number }[], fftSize: number|null }
 *   | { ok: false, reason: 'stepTooFine'|'outsideRecording', suggestRate: number|null, hops: false, recentre: false, windows: [], fftSize: null }}
 *   from/to: an index range into channels, `to` exclusive.
 */
export function planWindows(channels, {
  rateHz, captureCentreHz, candidateRates = null, usableFraction = scanUsableFraction(rateHz), dcGuardHz = SCAN_DC_GUARD_HZ,
  fixedCentreHz,
}) {
  const n = channels.length;
  if (n === 0) return { ok: true, hops: false, recentre: false, windows: [], fftSize: null };
  let narrowest = Infinity;
  for (const ch of channels) narrowest = Math.min(narrowest, halfWidth(ch) * 2);
  if (!fitsBins(rateHz, narrowest)) {
    let suggestRate = null;
    for (const rate of Array.isArray(candidateRates) ? candidateRates : []) {
      if (Number.isFinite(rate) && rate > 0 && fitsBins(rate, narrowest) && (suggestRate === null || rate > suggestRate)) suggestRate = rate;
    }
    return { ok: false, reason: 'stepTooFine', suggestRate, hops: false, recentre: false, windows: [], fftSize: null };
  }
  if (typeof fixedCentreHz === 'number' && Number.isFinite(fixedCentreHz)) {
    if (!fitsAt(channels, 0, n, fixedCentreHz, (rateHz * usableFraction) / 2, 0)) {
      return { ok: false, reason: 'outsideRecording', suggestRate: null, hops: false, recentre: false, windows: [], fftSize: null };
    }
    return { ok: true, hops: false, recentre: false, windows: [{ centreHz: fixedCentreHz, from: 0, to: n }], fftSize: scanFftSize(rateHz, narrowest) };
  }
  const lay = fftSize => layWindows(channels, {
    rateHz, captureCentreHz, half: (rateHz * usableFraction) / 2, guard: Math.max(dcGuardHz, (DC_GUARD_BINS * rateHz) / fftSize), fftSize,
  });
  let plan = lay(scanFftSize(rateHz, narrowest));
  // Finer bins narrow the guard. A size that saves nothing does not mean a
  // larger one cannot (the guard and the window edges interact), so every
  // size up to the cap is tried; a strictly smaller count wins.
  for (let size = plan.fftSize * 2; plan.windows.length > 1 && size <= SCAN_FFT_MAX; size *= 2) {
    if (!fftFitsFrame(rateHz, size)) continue;
    const finer = lay(size);
    if (finer.windows.length < plan.windows.length) plan = finer;
  }
  return plan;
}

function layWindows(channels, { rateHz, captureCentreHz, half, guard, fftSize }) {
  const n = channels.length;
  if (fitsAt(channels, 0, n, captureCentreHz, half, guard)) {
    return { ok: true, hops: false, recentre: false, windows: [{ centreHz: captureCentreHz, from: 0, to: n }], fftSize };
  }
  const windows = [];
  // Every window after the first sits on the first one's bin grid (its
  // centre a whole number of bins away), so two windows give a channel the
  // same bins and read the same level for it. Off the grid the boundary
  // pair's bins split differently in each capture: a carrier just short of
  // the midpoint read 3–6 dB louder in the OTHER window's channel in both,
  // and the outside-neighbour margin (OUTSIDE_PEAK_MARGIN_DB) suppressed it
  // twice (found when the usable share became 0.75).
  let grid = null;
  const centreFor = (from, to) => (grid ? pickCentreOnGrid(channels, from, to, half, guard, grid) : pickCentre(channels, from, to, half, guard));
  let from = 0;
  while (from < n) {
    // Adding a channel only adds constraints, so "a centre exists" holds
    // for a prefix of the remaining channels: binary-search its end.
    let lo = from + 1;
    let hi = n;
    if (Number.isNaN(centreFor(from, lo))) {
      // One channel wider than the usable span: measure what fits, the
      // window centred a guard below it (most of the channel inside, its
      // edges as they fall), on the grid at or below that point.
      const ch = channels[from];
      const below = ch.freqHz - guard;
      const centreHz = grid ? Math.floor(grid.originHz + Math.floor((below - grid.originHz) / grid.stepHz + 1e-9) * grid.stepHz) : below;
      windows.push({ centreHz, from, to: lo });
      grid ??= { originHz: centreHz, stepHz: rateHz / fftSize };
      from = lo;
      continue;
    }
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (Number.isNaN(centreFor(from, mid))) hi = mid - 1;
      else lo = mid;
    }
    const centreHz = centreFor(from, lo);
    windows.push({ centreHz, from, to: lo });
    grid ??= { originHz: centreHz, stepHz: rateHz / fftSize };
    from = lo;
  }
  return { ok: true, hops: windows.length > 1, recentre: windows[0].centreHz !== captureCentreHz, windows, fftSize };
}
