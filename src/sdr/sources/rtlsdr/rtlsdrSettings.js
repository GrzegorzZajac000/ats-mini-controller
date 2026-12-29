// App code, written for ATS Mini Controller (2026).
//
// The RTL stick's hardware settings in a profile: their factory
// defaults and the sanitisers SdrService#loadProfile runs on them, the
// pre-HF-select `directSampling` migration included. The service merges
// these with its generic settings (display, audio, recording, scanner),
// which stay its own. Nothing on disk changes: same keys, same values, the
// same flat profile in ats-mini-sdr-settings (sticks['vid:pid:serial']).
//
// Rates, tuner widths and gain stages are read from the capabilities passed
// in (the RTL static ones by default), so a second driver's profile next to
// an RTL one is judged by its own lists. tests/unit/sdrRtlsdrSettings.test.js
// runs every stored shape through loadProfile and through this: identical.
//
// The measured IF-filter table's own sanitiser is the clean-room
// tuner/r8xx-filter.js (pure rules, no I/O; it imports only the USB
// constants), never the tuner driver.

import {
  FILTER_ALGO_VERSION,
  FILTER_TABLE_VERSION,
  sanitizeFilterTable,
} from '../../tuner/r8xx-filter.js';
import { HF_MODES, RTLSDR_DEFAULT_SAMPLE_RATE, RTLSDR_STATIC_CAPABILITIES } from './rtlsdrCapabilities.js';

// The stored filter table's rules, handed on to SdrService (its schema and
// method versions, the sanitiser, a configuration's width and the Source
// panel's option list), so the service reads them from the driver's own
// light file rather than from the tuner folder
// (tests/unit/sdrDriverBoundary.test.js, the transitional list).
export {
  FILTER_ALGO_VERSION,
  FILTER_TABLE_VERSION,
  describeBandwidthOptions,
  sanitizeFilterTable,
  widthOf,
} from '../../tuner/r8xx-filter.js';

/**
 * The factory sample rate before it moved to 1.8 MS/s. Every first
 * connect stored the whole settings, so each stick seen before then has
 * 2.4 MS/s in its profile whether or not the user ever picked it.
 */
export const RTLSDR_LEGACY_DEFAULT_SAMPLE_RATE = 2_400_000;

/**
 * The profile version from which a stored rate is the user's own (SdrService
 * writes it as `profileVersion` on every profile it saves). Below it (no
 * marker) a rate equal to the legacy default is read as that default.
 */
export const RATE_PROFILE_VERSION = 2;

/**
 * A stored profile with the legacy default rate moved to today's default:
 * only a profile written before the marker (no `profileVersion` ≥ 2) that
 * holds exactly 2.4 MS/s (within 1 Hz, coercion included). Any other rate,
 * or any rate in a marked profile, is the user's and is kept. Returns the
 * input itself when nothing moves, else a shallow copy.
 * @param {*} stored the stick's stored profile (anything JSON can hold)
 */
export function migrateLegacyRate(stored) {
  if (!stored || typeof stored !== 'object') return stored;
  if (Number(stored.profileVersion) >= RATE_PROFILE_VERSION) return stored;
  if (!(Math.abs(stored.sampleRate - RTLSDR_LEGACY_DEFAULT_SAMPLE_RATE) < 1)) return stored;
  return { ...stored, sampleRate: RTLSDR_DEFAULT_SAMPLE_RATE };
}

/**
 * A new stick's hardware settings (SdrService DEFAULT_SETTINGS, the same
 * values). Replaced, never mutated: the objects are shared across profiles.
 */
export const HARDWARE_DEFAULTS = Object.freeze({
  sampleRate: RTLSDR_DEFAULT_SAMPLE_RATE,
  // Auto: with the software IF VGA loop the tuner AGC
  // clipped 0 % on the real stick at 14 points (it clipped 66–76 % beside
  // RMF FM without it, hence the earlier interim manual default). A stored
  // profile keeps the mode it has.
  gainMode: 'auto',
  // The manual gain a new stick starts from (measured on a
  // real R820T stick 2026-10-16: the ADC clips from 20.7 dB near a strong FM
  // station, and the old 38.6 dB clipped 74 % of the samples). One tuner
  // step below the first that clipped; used once the user picks Manual.
  gain: 19.7,
  // Per-stage tuner gains ("LNA 11 · Mixer 10 · VGA 8").
  stageGain: Object.freeze({ lna: 11, mixer: 10, vga: 8 }),
  // 'auto' (V4 upconverter / direct sampling below the tuner floor),
  // 'directI', 'directQ', 'converter' (external, via converterOffsetMhz) or
  // 'off'. Replaces the pre-HF-select `directSampling` branch setting.
  hfMode: 'auto',
  ppm: 0,
  tunerBandwidth: 0,
  // The stick's measured IF-filter table (schema in tuner/r8xx-filter.js).
  tunerFilterCal: null,
  rtlAgc: false,
  offsetTuning: false,
  // "Don't ask again for this stick" (the bias-T alertdialog). The bias-T
  // state itself never persists.
  biasTConfirmed: false,
});

export const HARDWARE_KEYS = Object.freeze(Object.keys(HARDWARE_DEFAULTS));

// Pre-HF-select profiles stored only the sampling branch (and no hfMode).
function migrateDirectSampling(stored) {
  const branch = stored?.directSampling;
  if (branch === 'i') return 'directI';
  if (branch === 'q') return 'directQ';
  if (branch === 'off') return 'off';
  return 'auto';
}

function sanitizeStages(stages, caps) {
  const rows = caps.gain.stages;
  const ok = stages && rows.every(({ id, min, max }) => Number.isInteger(stages[id]) && stages[id] >= min && stages[id] <= max);
  return Object.fromEntries(rows.map(({ id, min, defaultValue }) => [id, ok ? stages[id] : defaultValue ?? min]));
}

/**
 * The hardware part of a stored profile, sanitised as loadProfile does:
 * each key as stored when present (even a value the rules below keep, such
 * as a ppm or a gain of any type: loadProfile never judged those), else the
 * default; then the gain mode, the rate (an unmarked profile's old factory
 * 2.4 MS/s first becomes today's default, migrateLegacyRate; then one of the
 * offered rates within 1 Hz, so a rate the device reported back still matches), the tuner width
 * (one of the offered widths, else auto), the filter table (a table of a
 * schema or method this app does not know is kept exactly as stored, a
 * damaged one is null), the HF mode (from the legacy branch when none or an
 * unknown one was stored),
 * the stage gains (all valid or the defaults) and the two flags.
 * @param {*} stored the stick's stored profile (anything JSON can hold)
 * @param {import('../capabilities.js').SourceCapabilities} [caps]
 * @returns {Object} the HARDWARE_KEYS; fresh objects, except a foreign filter table, kept as stored
 */
export function sanitizeHardware(stored, caps = RTLSDR_STATIC_CAPABILITIES) {
  const out = { ...HARDWARE_DEFAULTS };
  // The old factory rate of an unmarked profile is today's default.
  stored = migrateLegacyRate(stored);
  if (stored) {
    for (const key of HARDWARE_KEYS) {
      if (stored[key] !== undefined) out[key] = stored[key];
    }
  }
  if (!['auto', 'manual'].includes(out.gainMode)) out.gainMode = HARDWARE_DEFAULTS.gainMode;
  // The service's comparison, coercion included (a stored '2400000' matches).
  out.sampleRate = caps.sampleRates.find(r => Math.abs(r - out.sampleRate) < 1) ?? caps.defaultSampleRate;
  if (!(caps.bandwidth?.optionsHz ?? [0]).includes(out.tunerBandwidth)) out.tunerBandwidth = 0;
  const cal = out.tunerFilterCal;
  const foreign = cal && typeof cal === 'object' && !Array.isArray(cal)
    && (cal.v !== FILTER_TABLE_VERSION || cal.algo !== FILTER_ALGO_VERSION);
  out.tunerFilterCal = foreign ? cal : sanitizeFilterTable(cal);
  // Judged on what was stored, not on `out`: the default already filled a
  // missing hfMode in, which would hide every legacy profile.
  if (!HF_MODES.includes(stored?.hfMode)) out.hfMode = migrateDirectSampling(stored);
  out.stageGain = sanitizeStages(out.stageGain, caps);
  if (typeof out.offsetTuning !== 'boolean') out.offsetTuning = false;
  if (typeof out.biasTConfirmed !== 'boolean') out.biasTConfirmed = false;
  return out;
}
