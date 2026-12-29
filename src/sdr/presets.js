// Presets: a named set of receiver settings applied in one
// press, never a frequency. App code (not a port).
//
// A preset holds up to three parts, each chosen when it is saved:
// - demod: the VFO fields of the demodulator (PRESET_DEMOD_FIELDS), applied
//   to one VFO. Never its id, frequency, mute, solo, colour, manual notch
//   frequencies or tuning mode: those belong to that VFO and that band;
// - audio: the Audio section's sound (PRESET_AUDIO_FIELDS), global;
// - display: the Display section's look (PRESET_DISPLAY_FIELDS), global.
// Never a capture setting (rate, centre, gain, decimation): those are a
// scene's and the stick's profile's.
//
// Six built-ins live here as code data (read-only, ids `builtin:*`); the
// user's own are stored by SdrService in the settings key (`presets`,
// global like the bookmarks), at most MAX_PRESETS, each sanitised field by
// field when it comes back (sanitizePreset). This module imports only the
// tuning tables, so the presets UI can read the built-ins without pulling
// in the engine.

import {
  AGC_DECAY_OPTIONS_MS,
  AGC_HANG_OPTIONS_MS,
  AGC_PRESET_IDS,
  AGC_THRESHOLD_MAX_DBFS,
  AGC_THRESHOLD_MIN_DBFS,
  AUDIO_FILTERS,
  AVERAGING_MAX,
  AVERAGING_MIN,
  COLOUR_MAPS,
  CTCSS_TONES,
  DB_BOTTOM_MAX,
  DB_BOTTOM_MIN,
  DB_RANGE_MODES,
  DB_TOP_MAX,
  DB_TOP_MIN,
  DEEMPHASIS_OPTIONS_US,
  DEVIATION_OPTIONS_KHZ,
  FFT_SIZE_OPTIONS,
  FFT_WINDOWS,
  FILTER_SHAPES,
  NR_PROFILES,
  RAW_OUTPUTS,
  RDS_REGIONS,
  SQUELCH_OPEN_ON,
  STEP_OPTIONS_HZ,
  TAIL_OPTIONS_MS,
  TONE_MAX_DB,
  TONE_MIN_DB,
  VFO_MODE_MORE,
  VFO_MODE_ORDER,
  WATERFALL_MAX_ROWS,
  WATERFALL_MIN_ROWS,
  clampSquelchDbfs,
  clampSquelchSnrDb,
} from './tuning.js';

export const MAX_PRESETS = 50;
export const MAX_PRESET_NAME = 40;

// The VFO fields a demodulator part carries, in the Radio section's order.
export const PRESET_DEMOD_FIELDS = Object.freeze([
  'mode', 'bandwidth', 'filterShape', 'passbandHz', 'stepHz', 'stepSnap',
  'squelchEnabled', 'squelchDbfs', 'squelchSnrDb', 'squelchOpenOn', 'squelchTailMs',
  'ctcssHz', 'highpass',
  'agcPreset', 'agcThresholdDbfs', 'agcDecayMs', 'agcHangMs',
  'nrEnabled', 'nrProfile', 'nbEnabled', 'autoNotch',
  'deEmphasisUs', 'deviationKhz', 'stereo', 'rdsRegion', 'cwPitchHz', 'rawOutput',
]);

// The Audio section's sound: the master filter and the two tone shelves.
// Not the volume (a preset must not change how loud the room is), the
// output device (this computer's, not the setting's), background play or
// keeping the screen awake (how the app behaves, not how it sounds).
export const PRESET_AUDIO_FIELDS = Object.freeze(['audioFilter', 'bassDb', 'trebleDb']);

export const PRESET_DISPLAY_FIELDS = Object.freeze([
  'fftSize', 'fftWindow', 'averaging', 'colourMap', 'dbMode', 'dbTop', 'dbBottom', 'waterfallRows',
]);

const PART_FIELDS = Object.freeze({
  demod: PRESET_DEMOD_FIELDS,
  audio: PRESET_AUDIO_FIELDS,
  display: PRESET_DISPLAY_FIELDS,
});
export const PRESET_PARTS = Object.freeze(Object.keys(PART_FIELDS));

// One rule per field: the clean value, or undefined when the value cannot
// be one (dropped, not defaulted: a preset sets only what it knows). A
// number out of range clamps, as the service's own sanitisers do.
const oneOf = list => value => (list.includes(value) ? value : undefined);
const bool = value => (typeof value === 'boolean' ? value : undefined);
const clamped = (min, max, round = true) => value => (
  Number.isFinite(value) ? Math.min(max, Math.max(min, round ? Math.round(value) : value)) : undefined
);
const MODES = [...VFO_MODE_ORDER, ...VFO_MODE_MORE];

const RULES = Object.freeze({
  // demod
  mode: oneOf(MODES),
  bandwidth: value => (Number.isFinite(value) && value > 0 ? Math.round(value) : undefined),
  filterShape: oneOf(FILTER_SHAPES),
  passbandHz: clamped(-9500, 9500),
  stepHz: oneOf(STEP_OPTIONS_HZ),
  stepSnap: bool,
  squelchEnabled: bool,
  squelchDbfs: value => (Number.isFinite(value) ? clampSquelchDbfs(value) : undefined),
  squelchSnrDb: value => (Number.isFinite(value) ? clampSquelchSnrDb(value) : undefined),
  squelchOpenOn: oneOf(SQUELCH_OPEN_ON),
  squelchTailMs: oneOf(TAIL_OPTIONS_MS),
  ctcssHz: value => (value === 0 || CTCSS_TONES.includes(value) ? value : undefined),
  highpass: bool,
  agcPreset: oneOf(AGC_PRESET_IDS),
  agcThresholdDbfs: clamped(AGC_THRESHOLD_MIN_DBFS, AGC_THRESHOLD_MAX_DBFS, false),
  agcDecayMs: oneOf(AGC_DECAY_OPTIONS_MS),
  agcHangMs: oneOf(AGC_HANG_OPTIONS_MS),
  nrEnabled: bool,
  nrProfile: oneOf(NR_PROFILES),
  nbEnabled: bool,
  autoNotch: bool,
  deEmphasisUs: oneOf(DEEMPHASIS_OPTIONS_US),
  deviationKhz: oneOf(DEVIATION_OPTIONS_KHZ),
  stereo: bool,
  rdsRegion: oneOf(RDS_REGIONS),
  cwPitchHz: clamped(200, 2000),
  rawOutput: oneOf(RAW_OUTPUTS),
  // audio
  audioFilter: oneOf(AUDIO_FILTERS),
  bassDb: clamped(TONE_MIN_DB, TONE_MAX_DB),
  trebleDb: clamped(TONE_MIN_DB, TONE_MAX_DB),
  // display (dbTop / dbBottom are kept apart by the service's setters)
  fftSize: oneOf(FFT_SIZE_OPTIONS),
  fftWindow: oneOf(FFT_WINDOWS),
  averaging: clamped(AVERAGING_MIN, AVERAGING_MAX, false),
  colourMap: oneOf(COLOUR_MAPS),
  dbMode: oneOf(DB_RANGE_MODES),
  dbTop: clamped(DB_TOP_MIN, DB_TOP_MAX),
  dbBottom: clamped(DB_BOTTOM_MIN, DB_BOTTOM_MAX),
  waterfallRows: clamped(WATERFALL_MIN_ROWS, WATERFALL_MAX_ROWS),
});

/** A part from loose input: its known fields that hold a usable value, or null when none do. */
export function sanitizePart(part, stored) {
  const fields = PART_FIELDS[part];
  if (!fields || !stored || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const clean = {};
  for (const key of fields) {
    const value = RULES[key](stored[key]);
    if (value !== undefined) clean[key] = value;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/** A preset name: trimmed, at most MAX_PRESET_NAME characters; null when empty. */
export function presetName(name) {
  if (typeof name !== 'string') return null;
  const trimmed = name.trim().slice(0, MAX_PRESET_NAME).trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * One saved preset from storage (or a caller), as { id, name, parts:
 * { demod, audio, display } } with each part an object or null. Field by
 * field: an unknown field or a value that cannot be one is dropped, not the
 * preset. Null when the core is unusable: no id, no name, or no part with a
 * field left (there would be nothing to apply).
 */
export function sanitizePreset(stored) {
  if (!stored || typeof stored !== 'object') return null;
  if (typeof stored.id !== 'string' || stored.id === '') return null;
  const name = presetName(stored.name);
  if (name === null) return null;
  const from = stored.parts && typeof stored.parts === 'object' ? stored.parts : {};
  const parts = {};
  for (const part of PRESET_PARTS) parts[part] = sanitizePart(part, from[part]);
  if (PRESET_PARTS.every(part => parts[part] === null)) return null;
  return { id: stored.id, name, parts };
}

const freezePreset = preset => Object.freeze({
  ...preset,
  parts: Object.freeze({
    demod: preset.parts.demod ? Object.freeze({ ...preset.parts.demod }) : null,
    audio: null,
    display: null,
  }),
});

// The built-ins (the tests check each against the demodulators and
// STEP_OPTIONS_HZ). `name` is the English name, the UI's fallback: the
// presets UI names a built-in by its id in each locale. Demodulator only;
// two values are resolved per VFO at apply time (presetDemodFor):
// - `regionalDeEmphasis`: 50 µs, or 75 µs where the VFO's RDS region is
//   the Americas (Broadcast FM);
// - `squelchAuto`: the squelch on at Auto's value, measured on the VFO's
//   channel when it has one (the service's autoSquelch; idle it keeps the
//   threshold it has). No built-in sets it any more: the squelch is off
//   by default, so no built-in touches the squelch
//   switch; the VFO keeps the one its user set.
export const BUILTIN_PRESETS = Object.freeze([
  freezePreset({
    id: 'builtin:fm',
    name: 'Broadcast FM',
    builtIn: true,
    regionalDeEmphasis: true,
    parts: { demod: { mode: 'wfm', bandwidth: 200_000, stereo: true, deEmphasisUs: 50 } },
  }),
  freezePreset({
    id: 'builtin:air',
    name: 'Airband',
    builtIn: true,
    parts: { demod: { mode: 'am', bandwidth: 6_000, stepHz: 8_330 } },
  }),
  freezePreset({
    id: 'builtin:voice',
    name: '2 m / 70 cm voice',
    builtIn: true,
    parts: { demod: { mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, ctcssHz: 0 } },
  }),
  freezePreset({
    id: 'builtin:pmr',
    name: 'PMR446',
    builtIn: true,
    // 6.25 kHz: the PMR446 channels sit on a 6.25 kHz raster.
    parts: { demod: { mode: 'nfm', bandwidth: 12_500, stepHz: 6_250 } },
  }),
  freezePreset({
    id: 'builtin:ssb',
    name: 'SSB voice',
    builtIn: true,
    parts: { demod: { mode: 'usb', bandwidth: 2_700, agcPreset: 'medium' } },
  }),
  freezePreset({
    id: 'builtin:cw',
    name: 'CW narrow',
    builtIn: true,
    parts: { demod: { mode: 'cw', bandwidth: 500, cwPitchHz: 700 } },
  }),
]);

export function builtinPreset(id) {
  return BUILTIN_PRESETS.find(preset => preset.id === id) ?? null;
}

/**
 * The demodulator fields a preset sets on this VFO (a new object), with the
 * built-ins' per-VFO values resolved: Broadcast FM's de-emphasis by the
 * VFO's RDS region. `squelchAuto` is not a field and is left out; the
 * service reads it from the preset. Null for a preset without the part.
 */
export function presetDemodFor(preset, vfo) {
  const demod = preset?.parts?.demod;
  if (!demod) return null;
  const { squelchAuto: _auto, ...fields } = demod;
  if (preset.regionalDeEmphasis) fields.deEmphasisUs = vfo?.rdsRegion === 'americas' ? 75 : 50;
  return fields;
}
