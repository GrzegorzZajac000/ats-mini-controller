// Tuning tables for the RTL-SDR workspace: demodulator modes, per-mode
// bandwidth options, tuning steps and the dBFS-to-S-unit mapping.
//
// The mode list mirrors the Mode select (tune card) and the Radio
// accordion's segmented control: nine analog modes plus RAW and IQ. Digital
// voice has no entry: the demodulators cannot decode it, and a mode that
// only outputs noise would be a lie, not a control.
//
// Bandwidth defaults and option lists are standard practice (SDR#, GQRX,
// CubicSDR agree on these values); the design shows NFM 12.5 kHz and the
// quick chips 6.25 / 8.33 / 12.5 / 25 kHz, which this table reproduces.

// The nine modes on the segmented control, in the design's order; the select
// shows the same nine plus the "More" group below.
export const VFO_MODE_ORDER = ['nfm', 'wfm', 'am', 'sam', 'dsb', 'usb', 'lsb', 'cw', 'raw'];

export const VFO_MODE_MORE = ['cwr', 'iq'];

// Bookmark dot colours: token names, so a
// bookmark renders var(--color-fg-<colour>) in both themes.
export const BOOKMARK_COLOURS = ['accent', 'info', 'support', 'warning', 'danger', 'muted'];

// The group a bookmark without one joins (stored literally, like the name).
export const BOOKMARK_DEFAULT_GROUP = 'Favourites';

// Uppercase codes as shown in the UI (universal abbreviations, not i18n keys).
export const VFO_MODE_LABELS = {
  nfm: 'NFM',
  wfm: 'WFM',
  am: 'AM',
  sam: 'SAM',
  dsb: 'DSB',
  usb: 'USB',
  lsb: 'LSB',
  cw: 'CW',
  cwr: 'CW-R',
  raw: 'RAW',
  iq: 'IQ',
};

// Map an ATS Mini / logbook mode onto the closest VFO mode. Returns null
// when there is no sensible mapping (the caller keeps the current mode).
export function mapLogbookModeToVfo(mode) {
  if (!mode) return null;
  const upper = String(mode).toUpperCase();
  if (upper === 'FM' || upper === 'NFM') return 'nfm';
  if (upper === 'WFM') return 'wfm';
  if (upper === 'AM' || upper === 'SAM') return 'sam';
  if (upper === 'DSB') return 'dsb';
  // An FT8, FT4 or WSPR entry (a decoder spot) is tuned on its dial in USB.
  if (upper === 'USB' || upper === 'FT8' || upper === 'FT4' || upper === 'WSPR') return 'usb';
  if (upper === 'LSB') return 'lsb';
  if (upper === 'CW') return 'cw';
  return null;
}

const KHZ = 1000;

// Per-mode bandwidth options in Hz. `defaultHz` is applied when the mode
// changes (NFM 12.5 kHz). The quick chips in the Radio accordion
// show the whole list; lists stay short enough to fit one wrapped row.
export const BANDWIDTH_OPTIONS = {
  nfm: { defaultHz: 12500, optionsHz: [6250, 8330, 12500, 25000] },
  wfm: { defaultHz: 200000, optionsHz: [150000, 180000, 200000, 250000] },
  am: { defaultHz: 8000, optionsHz: [4000, 6000, 8000, 10000, 12000] },
  sam: { defaultHz: 8000, optionsHz: [4000, 6000, 8000, 10000, 12000] },
  dsb: { defaultHz: 8000, optionsHz: [4000, 6000, 8000, 10000, 12000] },
  usb: { defaultHz: 2700, optionsHz: [2200, 2400, 2700, 3000, 3300] },
  lsb: { defaultHz: 2700, optionsHz: [2200, 2400, 2700, 3000, 3300] },
  cw: { defaultHz: 500, optionsHz: [100, 200, 500, 1000] },
  cwr: { defaultHz: 500, optionsHz: [100, 200, 500, 1000] },
  raw: { defaultHz: 25000, optionsHz: [8000, 12500, 25000, 50000, 100000, 200000] },
  iq: { defaultHz: 25000, optionsHz: [8000, 12500, 25000, 50000, 100000, 200000] },
};

export function bandwidthForMode(mode) {
  return BANDWIDTH_OPTIONS[mode] ?? BANDWIDTH_OPTIONS.nfm;
}

// Tuning steps in Hz, narrowest first. 8.33 kHz is the airband raster,
// 9 kHz the MW raster — both standard step lists (SDR#, GQRX) include them.
export const STEP_OPTIONS_HZ = [
  100, 500, 1000, 2500, 5000, 6250, 8330, 9000, 10000, 12500, 20000, 25000, 50000, 100000,
  1000000,
];

export const DEFAULT_STEP_HZ = 12500;

// R820T/R828D tuning range. Direct sampling reaches down to ~0 Hz and the
// V4 upconverter covers HF through the same tuner, so the UI clamps to the
// union and lets the hardware report what it cannot do.
export const MIN_TUNE_HZ = 0;
export const MAX_TUNE_HZ = 1766000000;

// `maxHz`: the source's top (capabilities.maxTuneHz); the RTL stick's by default.
export function clampTuneHz(hz, maxHz = MAX_TUNE_HZ) {
  if (!Number.isFinite(hz)) return 0;
  return Math.min(maxHz, Math.max(MIN_TUNE_HZ, Math.round(hz)));
}

// Squelch thresholds in whole dB, per VFO: `squelchDbfs` for
// "Open on: level" and `squelchSnrDb` (dB over the channel's own noise
// floor) for "Open on: SNR", with `squelchEnabled` the switch. The field
// shows exactly the stored integer, so two presses never read the same.
// App code (not a port).
export const SQUELCH_DBFS_MIN = -120;
export const SQUELCH_DBFS_MAX = 0;
export const SQUELCH_SNR_MAX_DB = 40;
// What an old level of 0 (and a VFO that never had one) becomes: the
// squelch off, parked at −60 dBFS and 10 dB SNR (Auto's SNR margin), so
// switching it on starts from a usable threshold, not −80 or 0 dB.
export const SQUELCH_OFF_DBFS = -60;
export const SQUELCH_OFF_SNR_DB = 10;

export function clampSquelchDbfs(dbfs) {
  return Math.max(SQUELCH_DBFS_MIN, Math.min(SQUELCH_DBFS_MAX, Math.round(dbfs)));
}

export function clampSquelchSnrDb(db) {
  return Math.max(0, Math.min(SQUELCH_SNR_MAX_DB, Math.round(db)));
}

/**
 * The 0–100 squelch level stored by older versions, as the dB fields
 * (the migration table): 0 is the squelch off at −60 dBFS; a level L > 0 is on,
 * at round(−80 + 0.8 L) dBFS and round(0.3 L) dB SNR (the two formulas the
 * old slider drove the gate with). Garbage counts as 0, past the ends as
 * the end. Profiles, scenes and the Undo copy of a removed VFO all go
 * through this.
 */
export function legacySquelchToDb(level) {
  const l = Number.isFinite(level) ? Math.max(0, Math.min(100, level)) : 0;
  if (l === 0) return { enabled: false, dbfs: SQUELCH_OFF_DBFS, snrDb: SQUELCH_OFF_SNR_DB };
  return { enabled: true, dbfs: clampSquelchDbfs(-80 + 0.8 * l), snrDb: clampSquelchSnrDb(0.3 * l) };
}

// Squelch tail (hang) options, ms. 0 = off.
export const TAIL_OPTIONS_MS = [0, 100, 200, 300, 500, 1000];

// Standard EIA CTCSS tones, Hz. DCS codes live in the tones decoder
// (Golay-coded data, not a tone detect).
export const CTCSS_TONES = [
  67.0, 69.3, 71.9, 74.4, 77.0, 79.7, 82.5, 85.4, 88.5, 91.5, 94.8,
  97.4, 100.0, 103.5, 107.2, 110.9, 114.8, 118.8, 123.0, 127.3, 131.8,
  136.5, 141.3, 146.2, 151.4, 156.7, 159.8, 162.2, 165.5, 167.9, 171.3,
  173.8, 177.3, 179.9, 183.5, 186.2, 189.9, 192.8, 196.6, 199.5, 203.5,
  206.5, 210.7, 218.1, 225.7, 229.1, 233.6, 241.8, 250.3, 254.1,
];

// AGC preset multipliers over each demodulator's built-in attack/decay
// rates (the built-ins differ per demod for a reason — FM wants a faster
// loop than SSB — so presets scale rather than replace).
export const AGC_PRESETS = {
  slow: { attack: 0.5, decay: 0.2 },
  medium: { attack: 1, decay: 1 },
  fast: { attack: 2, decay: 5 },
};

// Custom-AGC decay, ms → base decay rate. Calibrated so 100 ms lands near
// the built-in medium (~0.0002 at the 48 kHz AGC reference rate).
export function agcDecayMsToRate(ms) {
  return 0.02 / Math.max(1, ms);
}

// Filter-shape tap multipliers for the demodulators' channel filters.
export const FILTER_SHAPES = ['soft', 'normal', 'sharp'];
export const FILTER_SHAPE_TAPS = { soft: 0.5, normal: 1, sharp: 2 };

// Capture-follow behaviour per VFO (Radio → Tuning): 'free' never moves the
// capture (the VFO may tune out of it), 'sticky' recenters past 90% of the
// edge (the historical behaviour), 'centre' keeps the VFO centered.
export const TUNING_MODES = ['free', 'sticky', 'centre'];

// Squelch metric (Radio → Open on): absolute signal level in dBFS, or dB
// above the channel's own noise estimate.
export const SQUELCH_OPEN_ON = ['level', 'snr'];

// AGC presets (Radio → AGC): three scalers over each demodulator's built-in
// loop plus off and the custom threshold/decay/hang triple. 'custom' is
// selected implicitly by editing any Custom AGC field.
export const AGC_PRESET_IDS = ['off', 'slow', 'medium', 'fast', 'custom'];

// Custom AGC ranges (the disclosure's three fields).
export const AGC_CUSTOM_DEFAULTS = Object.freeze({ thresholdDbfs: -60, decayMs: 250, hangMs: 0 });
export const AGC_THRESHOLD_MIN_DBFS = -100;
export const AGC_THRESHOLD_MAX_DBFS = -20;
export const AGC_DECAY_OPTIONS_MS = [10, 25, 50, 100, 250, 500, 1000, 2000];
export const AGC_HANG_OPTIONS_MS = [0, 25, 50, 100, 250, 500, 1000];

// Noise-reduction profiles ("Spectral subtraction, three profiles").
// Over-subtraction factor and spectral floor per profile; tuned so Normal
// takes ~10 dB off white noise while a tone loses under 3 dB.
export const NR_PROFILES = ['light', 'normal', 'strong'];
export const NR_PROFILE_PARAMS = {
  light: { subtract: 1.2, floor: 0.15 },
  normal: { subtract: 1.8, floor: 0.08 },
  strong: { subtract: 2.6, floor: 0.03 },
};

// Manual-notch ceiling per VFO (each is a biquad in the audio chain).
export const MAX_MANUAL_NOTCHES = 8;

// FM de-emphasis constants, µs (0 = off). Default: 50 (Europe).
export const DEEMPHASIS_OPTIONS_US = [0, 50, 75];

// NFM peak deviation, kHz. WFM ignores the setting (fixed 75 kHz).
export const DEVIATION_OPTIONS_KHZ = [2.5, 5];

// High-pass "hide CTCSS tone": fixed cutoff above the top CTCSS tone
// (254.1 Hz) with room for the filter skirt.
export const HIGHPASS_CUTOFF_HZ = 300;

// RDS region (decoder wave; persisted now so the choice survives).
export const RDS_REGIONS = ['off', 'europe', 'americas'];

// RAW-mode output routing. 'iq' is the (I+Q) mono mix until the Audio slice
// brings stereo (I = left, Q = right); the rest map straight onto the RAW
// demodulator's modes.
export const RAW_OUTPUTS = ['iq', 'i', 'q', 'magnitude', 'phase'];

// WFM stereo pilot, Hz (the badge locks on this tone in the composite).
export const STEREO_PILOT_HZ = 19000;

// VFO marker colours (CSS token names, theme-aware): A green, B blue, then
// amber, red, pale amber, near-white. The token set has no purple, so E/F
// sit close to C/D and to the page — acceptable for rarely-used slots 5-6.
export const VFO_COLOURS = [
  '--color-fg-accent',
  '--color-fg-info',
  '--color-fg-warning',
  '--color-fg-danger',
  '--color-fg-support',
  '--color-fg-default',
];

export function vfoColourToken(id) {
  const index = 'ABCDEF'.indexOf(id);
  return VFO_COLOURS[index < 0 ? 0 : index];
}

// Master-bus audio filter presets (Audio → Filter). Voice is the default;
// narrow/broadcast corners are app choices.
export const AUDIO_FILTERS = ['voice', 'narrow', 'broadcast', 'notch50', 'notch60', 'none'];
export const AUDIO_FILTER_PARAMS = {
  voice: { highpassHz: 200, lowpassHz: 3400 },
  narrow: { highpassHz: 300, lowpassHz: 2700 },
  broadcast: { highpassHz: 50, lowpassHz: 15000 },
  notch50: { notchHz: 50 },
  notch60: { notchHz: 60 },
  none: {},
};

// Master tone controls, dB (shelves at 250 Hz / 3 kHz, S = 1).
export const TONE_MIN_DB = -12;
export const TONE_MAX_DB = 12;
export const BASS_SHELF_HZ = 250;
export const TREBLE_SHELF_HZ = 3000;

// Audio mini-spectrum: FFT size and bar count for the sdrAudioSpectrum event.
export const AUDIO_SPECTRUM_FFT = 512;
export const AUDIO_SPECTRUM_BINS = 24;

// RTL-SDR Blog V4: HF 0–28.8 MHz arrives through the built-in upconverter,
// which the tuner layer drives (src/sdr/tuner/r820t.js) and reports as RF.
// Its 28.8 MHz is the identity file's (tuner/blogV4.js), read by the RTL
// capabilities (capabilities.hf.upconverterHz, which the panels read); this
// file holds no V4 fact.

// Non-V4 automatic HF: below the R8xx tuner's floor the engine engages
// direct sampling on the Q branch (the V3 route) at every HF frequency. The
// I branch is a manual choice only since the 2026-10-16 hardware campaign
// found it dead on a real stick, where the old split used it below 5 MHz
// (rtlsdrPaths.js#directMethodFor).
export const DIRECT_SAMPLING_MAX_HZ = 24000000;

// R8xx manual gain range, dB (0 … 49.6 dB).
export const GAIN_MIN_DB = 0;
export const GAIN_MAX_DB = 49.6;

// The device-info USB throughput test:
// these six rates, five seconds each, top-down.
export const USB_TEST_RATES_HZ = [3200000, 2880000, 2560000, 2400000, 2048000, 1024000];
export const USB_TEST_SECONDS_PER_RATE = 5;

// Decimation factors the Source panel offers (1 = off).
export const DECIMATION_OPTIONS = [1, 2, 4, 8, 16];

// Tuner IF bandwidths, Hz. 0 = Auto: the tuner's default filter, or, once
// the stick's filter has been measured ("Measure tuner filter"), the
// narrowest measured configuration whose -1 dB passband covers the capture.
// A manual width needs that measurement (src/sdr/tuner/r8xx-filter.js).
export const TUNER_BW_OPTIONS_HZ = [
  0, 500000, 1000000, 1500000, 2000000, 2500000, 3000000, 3500000, 4000000,
  4500000, 5000000, 5500000, 6000000, 6500000, 7000000, 7500000, 8000000,
];

// dBFS to S-units. The design pins the scale: −63 dBFS reads S9+10, so S9
// sits at −73 dBFS and each S-unit spans 6 dB down to S0 at −127 dBFS.
// Uncalibrated (an RTL-SDR has no absolute level reference) — an
// approximation, documented as such next to the meter.
export function dbfsToS(dbfs) {
  const sFloat = (dbfs + 127) / 6;
  if (sFloat >= 9) {
    const plus = Math.round(dbfs + 73);
    return plus > 0 ? `S9+${plus}` : 'S9';
  }
  return `S${Math.max(0, Math.floor(sFloat))}`;
}

// Meter fill 0..1 across S0..S9+60 (the scale engraved on the meter).
export function dbfsToMeterFill(dbfs) {
  const clamped = Math.min(-13, Math.max(-127, dbfs));
  return (clamped + 127) / 114;
}

// ---------------------------------------------------------------------------
// Display. The option lists are the standard SDR sets (SDR++/GQRX offer the
// same).
// ---------------------------------------------------------------------------

// FFT lengths the spectrum engine accepts (powers of two; the FFT class
// requires them). Default 8192 (293 Hz/bin at 2.4 MS/s).
export const FFT_SIZE_OPTIONS = [1024, 2048, 4096, 8192, 16384, 32768];
export const FFT_SIZE_DEFAULT = 8192;

// Window presets. The port offers gaussian/kaiser too, but those need a
// shape parameter the design has no row for — the six fixed windows only.
export const FFT_WINDOWS = ['rectangular', 'hann', 'hamming', 'blackman', 'blackman-harris', 'flattop'];
export const FFT_WINDOW_DEFAULT = 'blackman-harris';

// Averaging slider: EMA weight of the NEW frame (the example's
// SpectrumAnalyzer clamps it to 0.01..1; 1 = no averaging). Default: 0.30.
export const AVERAGING_MIN = 0.01;
export const AVERAGING_MAX = 1;
export const AVERAGING_STEP = 0.01;
export const AVERAGING_DEFAULT = 0.3;

// Spectrum frame rate, fps. The engine throttles FFT work to this; the
// waterfall advances on the same clock. Default: 30.
export const FRAME_RATE_OPTIONS = [10, 15, 30, 60];
export const FRAME_RATE_DEFAULT = 30;

// dB range modes: 'auto' tracks the measured floor/ceiling, 'once' holds a
// single measurement, 'manual' follows the two fields. Default: auto
// at −40 top / −112 bottom (also the pre-measurement fallback).
export const DB_RANGE_MODES = ['auto', 'once', 'manual'];
export const DB_RANGE_DEFAULT = 'auto';
export const DB_TOP_DEFAULT = -40;
export const DB_BOTTOM_DEFAULT = -112;
export const DB_TOP_MIN = -120;
export const DB_TOP_MAX = 20;
export const DB_BOTTOM_MIN = -160;
export const DB_BOTTOM_MAX = 0;
// The fields refuse to cross: manual top stays this far above bottom.
export const DB_RANGE_MIN_SPAN = 6;

// dBm calibration offset (added to the dBFS reading). Default: 0 dB.
export const DBM_OFFSET_MIN_DB = -60;
export const DBM_OFFSET_MAX_DB = 60;
export const DBM_OFFSET_DEFAULT_DB = 0;

// Waterfall advance, rows per second. Default: 25.
export const WATERFALL_MIN_ROWS = 1;
export const WATERFALL_MAX_ROWS = 60;
export const WATERFALL_DEFAULT_ROWS = 25;

// Spectrum share of the center column's canvas stack, percent (35).
// 40 % by default (a taller spectrum; 35 % left the
// trace about a third of the plot).
export const SPECTRUM_HEIGHT_OPTIONS_PCT = [25, 35, 40, 50, 65];
export const SPECTRUM_HEIGHT_DEFAULT_PCT = 40;

// Band-plan overlay regions. The plan tables themselves land with the
// spectrum slice; the select only stores the choice until then.
export const IARU_REGIONS = ['region1', 'region2', 'region3'];
export const IARU_REGION_DEFAULT = 'region1';

// ---------------------------------------------------------------------------
// Waterfall colour maps. Original LUTs, sampled by hand from the design's
// gradient swatches (own colour maps, none copied from another app;
// Ionosphere by default). Stops are
// [position 0..1, '#rrggbb']; the LUT builder interpolates in sRGB.
// ---------------------------------------------------------------------------
export const COLOUR_MAPS = ['ionosphere', 'ember', 'sonar', 'contrast', 'ats', 'grey'];
export const COLOUR_MAP_DEFAULT = 'ionosphere';

export const COLOUR_MAP_STOPS = Object.freeze({
  ionosphere: Object.freeze([
    [0, '#01030c'], [0.12, '#06123f'], [0.26, '#0b2f86'], [0.4, '#1467c7'],
    [0.53, '#1fa7d6'], [0.64, '#3fd1b0'], [0.74, '#a6e36a'], [0.84, '#f6d04a'],
    [0.93, '#f4803a'], [1, '#fff1e4'],
  ]),
  ember: Object.freeze([
    [0, '#000000'], [0.2, '#2a0508'], [0.42, '#7a1210'], [0.62, '#c8411a'],
    [0.8, '#f29a2e'], [0.92, '#fbd36a'], [1, '#fff8e6'],
  ]),
  sonar: Object.freeze([
    [0, '#00040a'], [0.3, '#06224a'], [0.55, '#1560a0'], [0.78, '#56b4e0'],
    [0.92, '#bfe9f7'], [1, '#ffffff'],
  ]),
  contrast: Object.freeze([
    [0, '#000819'], [0.25, '#1b2a63'], [0.5, '#5a6690'], [0.75, '#b3a96c'],
    [1, '#fff08a'],
  ]),
  // The app's own green-to-amber map (its label is the app name, not a colour word).
  ats: Object.freeze([
    [0, '#000602'], [0.2, '#06301a'], [0.42, '#16693a'], [0.62, '#3fbf72'],
    [0.8, '#b5ffb5'], [0.92, '#ffe3a0'], [1, '#ffcf70'],
  ]),
  grey: Object.freeze([[0, '#000000'], [1, '#ffffff']]),
});

// ---------------------------------------------------------------------------
// Recording. The lists are the formats the recording engine
// writes itself (PCM WAV/RF64) or as JSON+raw (SigMF) — no third-party
// encoder involved. The IQ hint's "Also RF64, SigMF and 16-bit" enumerates
// the non-default options, so the list below is pinned by the design.
// ---------------------------------------------------------------------------

// What "Start recording" captures. Listed in this order; Audio first = default.
export const RECORD_MODES = ['audio', 'iq', 'both'];
export const RECORD_MODE_DEFAULT = 'audio';

// Audio containers. Both are plain PCM the engine writes itself.
export const AUDIO_FORMATS = ['wav16', 'wav32f'];
export const AUDIO_FORMAT_DEFAULT = 'wav16';

// IQ containers: 8-bit WAV (RTL-SDR's native byte pairs), 16-bit WAV,
// RF64 (WAV past 4 GiB) and SigMF (JSON metadata + raw data).
export const IQ_FORMATS = ['wav-u8', 'wav-s16', 'rf64', 'sigmf'];
export const IQ_FORMAT_DEFAULT = 'wav-u8';

// "Stop after", minutes (0 = Never). Default: Never.
export const STOP_AFTER_OPTIONS_MIN = [0, 1, 5, 15, 30, 60, 120];
export const STOP_AFTER_DEFAULT_MIN = 0;

// Scheduled-entry durations, minutes.
export const SCHEDULE_MINUTES_OPTIONS = [5, 15, 30, 60, 120];

// File-name template tokens. The design's default uses {freq}, {mode}, {utc};
// {date} is the same clock without the time (handy for daily folders).
export const NAME_TEMPLATE_DEFAULT = '{freq}_{mode}_{utc}';
export const NAME_TEMPLATE_MAX = 120;

// Bytes per complex sample the IQ size hint assumes (u8 I/Q pairs).
export const IQ_BYTES_PER_SAMPLE = 2;

// ---------------------------------------------------------------------------
// Spectrum view. The view is session state
// (zoom/pan are not persisted): widthHz across the canvas, centerHz under
// its middle. Defaults to the full capture; the design's 600 kHz of 2.4 MHz is
// one zoom-in from there.
// ---------------------------------------------------------------------------

// The narrowest zoom (10 kHz shows an NFM channel with context).
export const VIEW_MIN_WIDTH_HZ = 10000;
// Each Zoom press halves/doubles the width.
export const VIEW_ZOOM_STEP = 2;
// Auto-range headroom past the measured extremes.
export const DB_AUTO_MARGIN_DB = 3;
