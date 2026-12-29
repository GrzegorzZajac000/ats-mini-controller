// App code (not a port).
//
// Channel power from one scanner FFT frame, on the scale of the VFO's own
// level meter. The VFO squelch compares 20·log10 of the channel IQ's
// RMS (VfoChannel#getSignalLevel) with its threshold; the scanner reads the
// same quantity from linear bin powers (SpectrumAnalyzer#powerFrame): the
// sum of the bins across the channel divided by the window's equivalent
// noise bandwidth is the power inside those bins, so a carrier reads its
// own level and noise reads the noise in that width.
//
// One difference is the meter's own width. The VFO measures its level
// after its decimator, whose low-pass is far wider than the channel (NFM at
// 2.4 MS/s: ~45 kHz for a 12.5 kHz channel; its noise reads ~5.6 dB above
// the channel's). Measuring that wide would let a carrier light up the
// neighbouring channels, so the scanner keeps the channel's own bins and,
// when told the meter's width, adds the window's noise floor over the rest
// of it: noise then reads what the squelch reads, and a carrier still
// reads its level (levelNoiseBandwidthHz, channelPowersDb's `level`).

// A noise bin's power is exponential (chi-square, two degrees of freedom):
// its median is the mean × ln 2.
const LN2 = Math.LN2;

// The scanner FFT: at least this many bins across the narrowest channel,
// and never fewer than MIN_BINS_PER_CHANNEL (planWindows refuses the plan).
const BINS_PER_CHANNEL = 8;
export const MIN_BINS_PER_CHANNEL = 2;
export const SCAN_FFT_MIN = 1024;
// 8192, not 16 384: a 16 384-point FFT every 25 ms alone costs ~0.3× of one
// NFM VFO, past the scanner's budget of a quarter.
export const SCAN_FFT_MAX = 8192;
// The stick's DC spike (or the notch the DC remover leaves) through the
// Blackman-Harris window: a bin-centred line leaks into ±3 bins and no
// further (the window's four terms), so these bins count as the floor.
export const DC_MASK_BINS = 3;
// No channel centre closer to DC than this many bins (planWindows): a
// carrier one bin past the mask loses its main lobe's near side to it and
// reads ~1.2 dB low (3 dB half a bin nearer); two bins past, under 0.1 dB.
export const DC_GUARD_BINS = DC_MASK_BINS + 2;

// One power frame per 25 ms of stream…
export const SCAN_FRAME_MS = 25;
// …and per 50 ms at the 8192-point cap, which every plan reaches whose
// narrowest channel is under rate / 512 (4.69 kHz at 2.4 MS/s): SSB and CW
// bookmarks, narrow AM, 1 and 2.5 kHz steps. That FFT costs four times the
// 2048-point one, and every 25 ms it took the scan to ~0.23× of one NFM
// VFO, too near the quarter budget for slower machines.
// Holds then open after 100 ms.
export const SCAN_LARGE_FRAME_MS = 50;
export const scanFrameMs = fftSize => (fftSize >= SCAN_FFT_MAX ? SCAN_LARGE_FRAME_MS : SCAN_FRAME_MS);

/**
 * Whether `size` points fit in one frame of samples at that size's own
 * cadence (scanFrameMs): a frame shorter than its FFT would mix in the frame
 * before it. 8192 points every 50 ms fit from 163.84 kS/s, 4096 every
 * 25 ms from the same rate. The planner and the engine both size by it.
 */
export const fftFitsFrame = (rateHz, size) => Math.round((rateHz * scanFrameMs(size)) / 1000) >= size;

/**
 * The smallest power of two with BINS_PER_CHANNEL bins across the narrowest
 * channel (rate / minWidth × 8), clamped to 1024…8192 and to what one frame
 * holds (fftFitsFrame): 2048 for 12.5 kHz at 2.4 MS/s, 4096 for 6.25 kHz,
 * 8192 for 100 Hz at 240 kS/s.
 */
export function scanFftSize(rateHz, minWidthHz) {
  const want = minWidthHz > 0 ? (rateHz / minWidthHz) * BINS_PER_CHANNEL : SCAN_FFT_MIN;
  let size = Math.min(SCAN_FFT_MAX, Math.max(SCAN_FFT_MIN, 2 ** Math.ceil(Math.log2(Math.max(1, want)))));
  while (size > SCAN_FFT_MIN && !fftFitsFrame(rateHz, size)) size /= 2;
  return size;
}

/** The DC bins of an fftshifted frame read as the floor (DC_MASK_BINS). */
export function maskDc(power, floorPerBin, halfBins = DC_MASK_BINS) {
  const mid = power.length >> 1;
  const lo = Math.max(0, mid - halfBins);
  const hi = Math.min(power.length - 1, mid + halfBins);
  for (let b = lo; b <= hi; b++) power[b] = floorPerBin;
}

// 1/128 of a bin (1.7 Hz at 219.7 Hz bins, 9.2 Hz at 1172 Hz): far above
// the half hertz a whole-Hz tune moves a window off its grid, far below
// anything a channel edge means.
const EDGE_SNAP_BINS = 1 / 128;

/**
 * Inclusive bin ranges for channels[from, to) in an fftshifted frame (DC at
 * fftSize / 2) of a capture at centreHz: bin b, centred on (b − N/2) × rate/N
 * from the centre, belongs to a channel when that frequency lies in
 * [f − w/2, f + w/2), so neighbours spaced by their width never share a
 * bin. A channel narrower than a bin gets the bin it falls in.
 *
 * An edge within EDGE_SNAP_BINS of a bin centre counts as on it. Round
 * numbers put edges exactly on bin centres (1 kHz channels at 1.8 MS/s,
 * 8192 points, 675 kHz from the centre: bin 3072), and a hop window is
 * tuned to the whole Hz: half a hertz moved that bin to the other channel
 * in one window and not in the next, and a carrier just short of the
 * boundary read 3–6 dB louder on opposite sides in the two windows, so
 * neither opened it (found with the 0.75 usable share).
 * @returns {Int32Array} [lo0, hi0, lo1, hi1, …]
 */
export function channelBins(channels, from, to, { fftSize, rateHz, centreHz, defaultBwHz }) {
  const out = new Int32Array(Math.max(0, to - from) * 2);
  const binHz = rateHz / fftSize;
  const mid = fftSize / 2;
  const last = fftSize - 1;
  const edgeBin = x => Math.ceil(Math.round(x / EDGE_SNAP_BINS) * EDGE_SNAP_BINS - 1e-9);
  for (let k = from; k < to; k++) {
    const ch = channels[k];
    const width = Number.isFinite(ch.widthHz) && ch.widthHz > 0 ? ch.widthHz
      : Number.isFinite(ch.bandwidthHz) && ch.bandwidthHz > 0 ? ch.bandwidthHz : defaultBwHz;
    const offset = ch.freqHz - centreHz;
    let lo = edgeBin((offset - width / 2) / binHz) + mid;
    let hi = edgeBin((offset + width / 2) / binHz) + mid - 1;
    if (hi < lo) lo = hi = Math.round(offset / binHz) + mid;
    lo = Math.min(last, Math.max(0, lo));
    hi = Math.min(last, Math.max(lo, hi));
    out[(k - from) * 2] = lo;
    out[(k - from) * 2 + 1] = hi;
  }
  return out;
}

/**
 * 10·log10(Σ bin power / ENBW): the VfoChannel signal-level scale, one
 * dBFS per channel into `out` (Float32Array), returned. With `level` =
 * { floorPerBin, noiseBins } (the window's noiseFloorPerBin and the VFO
 * meter's width in bins, levelNoiseBandwidthHz / binHz: one number, or one
 * per channel of `bins` for channels of different modes, 0 = none), each
 * reading also gets the noise floor over the meter's width beyond the
 * channel's own bins: the squelch's reading of that channel in a quiet
 * neighbourhood.
 */
export function channelPowersDb(power, bins, enbw, out, level = null) {
  const count = bins.length >> 1;
  const floor = level ? level.floorPerBin : 0;
  const perChannel = level && typeof level.noiseBins === 'object';
  for (let k = 0; k < count; k++) {
    const lo = bins[2 * k];
    const hi = bins[2 * k + 1];
    let sum = 0;
    for (let b = lo; b <= hi; b++) sum += power[b];
    if (level) {
      const meterBins = perChannel ? level.noiseBins[k] : level.noiseBins;
      if (meterBins > 0) sum += floor * (meterBins - (hi - lo + 1));
    }
    out[k] = 10 * Math.log10(Math.max(sum / enbw, 1e-20));
  }
  return out;
}

/**
 * Mean noise power of a bin in [loBin, hiBin]: the median ÷ ln 2 (a noise
 * bin's power is exponential). A handful of occupied channels move the
 * median by a few bins, not the floor. `scratch` (≥ the range's length) is
 * the engine's preallocated copy; without one a copy is made.
 */
export function noiseFloorPerBin(power, loBin, hiBin, scratch = null) {
  const n = hiBin - loBin + 1;
  if (n <= 0) return 0;
  const work = scratch && scratch.length >= n ? scratch : new Float32Array(n);
  for (let i = 0; i < n; i++) work[i] = power[loBin + i];
  return select(work, n, n >> 1) / LN2;
}

// The k-th smallest of work[0, n) (in place): quickselect with a
// median-of-three pivot, O(n) on average, no allocation.
function select(work, n, k) {
  let left = 0;
  let right = n - 1;
  while (right > left) {
    const middle = (left + right) >> 1;
    // Order left, middle, right so the pivot is their median.
    if (work[middle] < work[left]) swap(work, middle, left);
    if (work[right] < work[left]) swap(work, right, left);
    if (work[right] < work[middle]) swap(work, right, middle);
    const pivot = work[middle];
    let i = left;
    let j = right;
    while (i <= j) {
      while (work[i] < pivot) i++;
      while (work[j] > pivot) j--;
      if (i <= j) {
        swap(work, i, j);
        i++;
        j--;
      }
    }
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else return work[k];
  }
  return work[k];
}

function swap(work, a, b) {
  const t = work[a];
  work[a] = work[b];
  work[b] = t;
}

/**
 * The noise bandwidth (Hz) a VfoChannel's level meter integrates over: its
 * level is the RMS of the decimator's output, so this is the decimator's
 * low-pass, rate × Σh² / (Σh)²; with no decimator, the whole capture. Read
 * from the live channel, so it follows the mode and the rate it runs at.
 */
export function levelNoiseBandwidthHz(vfoChannel) {
  const rate = vfoChannel?.sampleRate ?? 0;
  const taps = vfoChannel?.decimator?.iFilter?.coefficients;
  if (!taps || taps.length === 0) return rate;
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < taps.length; i++) {
    sum += taps[i];
    squares += taps[i] * taps[i];
  }
  return sum !== 0 ? (rate * squares) / (sum * sum) : rate;
}
