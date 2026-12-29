// Relative imports with an explicit `.js` extension, not the `@/` alias:
// this module is reachable from a plain-Node test script
// (scripts/test-devices.mjs, transitively via tuneToFrequency.js), which
// has no resolver for `@/` — see src/devices/registry.js for the
// established pattern. `@/` still works fine for every OTHER (bundled)
// caller of this file.
import { t } from '../i18n/t.js';
import { FIRMWARE_TYPES } from './firmware.js';
import { isSsbMode } from './modes.js';

const BAND_FREQUENCY_RANGES = {
  VHF: { min: 64000000, max: 108000000, modes: ['FM'], defaultMode: 'FM' },
  ALL: { min: 150000, max: 30000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '11M': { min: 25600000, max: 26100000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '13M': { min: 21500000, max: 21900000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '15M_SW': { min: 18900000, max: 19100000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '16M': { min: 17400000, max: 18100000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '19M': { min: 15100000, max: 15900000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '22M': { min: 13500000, max: 13900000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '25M': { min: 11000000, max: 13000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '31M': { min: 9000000, max: 11000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '41M': { min: 7000000, max: 9000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '49M': { min: 5000000, max: 7000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '60M': { min: 4000000, max: 5100000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '75M': { min: 3500000, max: 4000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '90M': { min: 3000000, max: 3500000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  MW3: { min: 1700000, max: 3500000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  MW2: { min: 495000, max: 1701000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  MW1: { min: 150000, max: 1800000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' },
  '160M': { min: 1800000, max: 2000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'LSB' },
  '80M': { min: 3500000, max: 4000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'LSB' },
  '40M': { min: 7000000, max: 7300000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'LSB' },
  '30M': { min: 10000000, max: 10200000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'LSB' },
  '20M': { min: 14000000, max: 14400000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'USB' },
  '17M': { min: 18000000, max: 18200000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'USB' },
  '15M': { min: 21000000, max: 21500000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'USB' },
  '12M': { min: 24800000, max: 25000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'USB' },
  '10M': { min: 28000000, max: 29700000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'USB' },
  CB: { min: 25000000, max: 28000000, modes: ['AM', 'LSB', 'USB'], defaultMode: 'AM' }
};

// ── Band cycling order of the ATS Mini firmware ────────────────────
// B (next band) cycles forward, b (previous band) cycles backward.
// "15M" appears twice: index 4 = SW broadcast (18.9-19.1 MHz, AM)
//                      index 24 = HAM (21-21.5 MHz, USB)
// Each entry: [deviceName, keyInBAND_FREQUENCY_RANGES, minHz, maxHz]

const BAND_ORDER = [
  { name: 'VHF',  key: 'VHF',   minHz: 64000000,  maxHz: 108000000 },
  { name: 'ALL',  key: 'ALL',   minHz: 150000,     maxHz: 30000000  },
  { name: '11M',  key: '11M',   minHz: 25600000,   maxHz: 26100000  },
  { name: '13M',  key: '13M',   minHz: 21500000,   maxHz: 21900000  },
  { name: '15M',  key: '15M_SW', minHz: 18900000,  maxHz: 19100000  }, // SW broadcast
  { name: '16M',  key: '16M',   minHz: 17400000,   maxHz: 18100000  },
  { name: '19M',  key: '19M',   minHz: 15100000,   maxHz: 15900000  },
  { name: '22M',  key: '22M',   minHz: 13500000,   maxHz: 13900000  },
  { name: '25M',  key: '25M',   minHz: 11000000,   maxHz: 13000000  },
  { name: '31M',  key: '31M',   minHz: 9000000,    maxHz: 11000000  },
  { name: '41M',  key: '41M',   minHz: 7000000,    maxHz: 9000000   },
  { name: '49M',  key: '49M',   minHz: 5000000,    maxHz: 7000000   },
  { name: '60M',  key: '60M',   minHz: 4000000,    maxHz: 5100000   },
  { name: '75M',  key: '75M',   minHz: 3500000,    maxHz: 4000000   },
  { name: '90M',  key: '90M',   minHz: 3000000,    maxHz: 3500000   },
  { name: 'MW3',  key: 'MW3',   minHz: 1700000,    maxHz: 3500000   },
  { name: 'MW2',  key: 'MW2',   minHz: 495000,     maxHz: 1701000   },
  { name: 'MW1',  key: 'MW1',   minHz: 150000,     maxHz: 1800000   },
  { name: '160M', key: '160M',  minHz: 1800000,    maxHz: 2000000   },
  { name: '80M',  key: '80M',   minHz: 3500000,    maxHz: 4000000   },
  { name: '40M',  key: '40M',   minHz: 7000000,    maxHz: 7300000   },
  { name: '30M',  key: '30M',   minHz: 10000000,   maxHz: 10200000  },
  { name: '20M',  key: '20M',   minHz: 14000000,   maxHz: 14400000  },
  { name: '17M',  key: '17M',   minHz: 18000000,   maxHz: 18200000  },
  { name: '15M',  key: '15M',   minHz: 21000000,   maxHz: 21500000  }, // HAM
  { name: '12M',  key: '12M',   minHz: 24800000,   maxHz: 25000000  },
  { name: '10M',  key: '10M',   minHz: 28000000,   maxHz: 29700000  },
  { name: 'CB',   key: 'CB',    minHz: 25000000,   maxHz: 28000000  },
];

// ── Key ↔ device name ──────────────────────────────────────────────
// The firmware band table has two entries called "15M" (SW broadcast and HAM),
// so BAND_FREQUENCY_RANGES keys them apart as '15M_SW' / '15M'. The radio's
// screen and the wire protocol (`#NN,BAND,FREQ,MODE`, status frames) only ever
// use the device name — a key must never leak into either.
const KEY_TO_DEVICE_NAME = { '15M_SW': '15M' };

const toDeviceBandName = key => KEY_TO_DEVICE_NAME[key] || key;

/**
 * The CB band shrank in firmware 2.34 — 25–30 MHz before, 25–28 MHz from 2.34
 * on. The table above carries the current (narrow) range; only a
 * positively-identified legacy unit gets the old top end, so unknown firmware
 * behaves exactly like 2.34+.
 */
const CB_LEGACY_MAX_HZ = 30000000;

const rangeForFirmware = (name, range, firmwareType) =>
  name === 'CB' && firmwareType === FIRMWARE_TYPES.LEGACY
    ? { ...range, max: CB_LEGACY_MAX_HZ }
    : range;

/**
 * Band range as the connected firmware sees it (only CB differs by version).
 * @param {string} name - Key in BAND_FREQUENCY_RANGES
 * @param {string|null} firmwareType - One of FIRMWARE_TYPES, or null if unknown
 */
const getBandRange = (name, firmwareType = null) => {
  const range = BAND_FREQUENCY_RANGES[name];
  return range ? rangeForFirmware(name, range, firmwareType) : null;
};

/**
 * Find a band's index in BAND_ORDER given the device-reported name and
 * the current frequency in Hz (needed to disambiguate the two "15M" bands).
 */
const findBandOrderIndex = (bandName, frequencyHz) => {
  const matches = [];
  BAND_ORDER.forEach((b, i) => { if (b.name === bandName) matches.push(i); });

  if (matches.length === 1) return matches[0];
  if (matches.length === 0) return -1;

  // Disambiguate "15M" by frequency range
  for (const idx of matches) {
    const b = BAND_ORDER[idx];
    if (frequencyHz >= b.minHz && frequencyHz <= b.maxHz) return idx;
  }
  return matches[0]; // fallback
};

/**
 * Calculate the shortest route between two band indices.
 * Returns { cmd: 'nextBand'|'previousBand', count }.
 */
const getShortestBandRoute = (fromIdx, toIdx) => {
  if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return { dir: 'next', count: 0 };

  const n = BAND_ORDER.length;
  const fwd = (toIdx - fromIdx + n) % n;
  const bwd = (fromIdx - toIdx + n) % n;

  return fwd <= bwd
    ? { dir: 'next', count: fwd }
    : { dir: 'prev', count: bwd };
};

/**
 * The presses from a band toward another. `direct` never wraps round the end
 * of the list: forks add their own bands there (RESONIK PL+, KR UI), so the
 * short way round lands wrong on them. From a band this table does not know
 * it is one step back, toward the bands it does.
 */
const getBandRoute = (fromIdx, toIdx, { direct = false } = {}) => {
  if (fromIdx < 0 && toIdx >= 0) return { dir: 'prev', count: 1 };
  if (!direct || toIdx < 0) return getShortestBandRoute(fromIdx, toIdx);
  return { dir: toIdx >= fromIdx ? 'next' : 'prev', count: Math.abs(toIdx - fromIdx) };
};

/** How many corrections a band change may take before it is left where it is. */
const MAX_BAND_HOPS = 12;

/**
 * Find the best matching band for a frequency, considering current band and mode.
 *
 * Band ranges overlap heavily, so a frequency alone never identifies a band:
 *   1) the radio's own band wins whenever it contains the frequency — it is the
 *      only source that can tell MW1 from MW2;
 *   2) MW1 (150–1800 kHz) is the canonical LW+MW band, so it beats MW2
 *      (495–1701 kHz) where both fit. Plain narrowest-first made MW1
 *      unreachable across the whole 495–1701 kHz broadcast range and labelled
 *      every MW station "MW2" while the radio showed "MW1";
 *   3) a band whose DEFAULT mode is the requested one beats one that merely
 *      supports it — an AM broadcast at 7200 kHz belongs in 41M, not in the
 *      40M HAM band, and an AM request at 1800 kHz must not land in 160M.
 *      FM counts as AM for a target outside VHF;
 *   4) narrowest first within a tier. ALL is excluded unless it is the only fit.
 *
 * Returns the table entry, so `.name` may be the '15M_SW' key — convert with
 * toDeviceBandName() before showing it or putting it on the wire.
 */
const findBandForFrequency = (freqHz, currentBand, currentMode, firmwareType = null) => {
  const matchingBands = getMatchingBands(freqHz, firmwareType);

  if (matchingBands.length === 0) return null;

  // Prefer current band if it contains the frequency ('15M' also matches the
  // '15M_SW' key — the device only ever reports the name).
  const currentMatch = matchingBands.find(
    b => b.name === currentBand || toDeviceBandName(b.name) === currentBand
  );
  if (currentMatch) return currentMatch;

  // Separate ALL from specific bands
  const specificBands = matchingBands.filter(b => b.name !== 'ALL');
  let candidates = specificBands.length > 0 ? specificBands : matchingBands;

  // MW1 covers everything MW2 does, so MW2 never wins on width alone
  if (candidates.some(b => b.name === 'MW1')) {
    candidates = candidates.filter(b => b.name !== 'MW2');
  }

  // FM exists only in VHF, so it says nothing about a shortwave target: rank
  // as an AM listener would. Otherwise every overlap went to the narrower ham
  // band (7300 kHz typed on FM landed in 40M LSB, the same entry from 25 m in
  // 41M AM; seen on a real radio, 2026-11-30).
  // CW is ranked as USB, the sideband it is received on.
  const mode = currentMode === 'FM' && !candidates.some(b => b.modes.includes('FM')) ? 'AM' : currentMode === 'CW' ? 'USB' : currentMode;
  const modeRank = b => {
    if (b.defaultMode === mode) return 0;
    return b.modes.includes(mode) ? 1 : 2;
  };

  return [...candidates].sort((a, b) => modeRank(a) - modeRank(b) || a.width - b.width)[0];
};

/** Whether a band takes a mode. CW (RESONIK) goes wherever USB does. */
const bandHasMode = (range, mode) => range.modes.includes(mode === 'CW' ? 'USB' : mode);

/**
 * Get all matching bands for a frequency (for display purposes)
 */
const getMatchingBands = (freqHz, firmwareType = null) => {
  const results = [];
  for (const [name, staticRange] of Object.entries(BAND_FREQUENCY_RANGES)) {
    const range = rangeForFirmware(name, staticRange, firmwareType);
    if (freqHz >= range.min && freqHz <= range.max) {
      results.push({ name, ...range, width: range.max - range.min });
    }
  }
  return results;
};

/**
 * Check if a frequency is valid for ANY band
 */
const isFrequencyValid = (freqHz, firmwareType = null) => {
  if (freqHz <= 0 || !Number.isFinite(freqHz)) return false;
  return getMatchingBands(freqHz, firmwareType).length > 0;
};

/**
 * Format frequency for display
 */
const formatFrequency = (freqHz, unit = 'auto') => {
  if (unit === 'MHz' || (unit === 'auto' && freqHz >= 1000000)) {
    return `${(freqHz / 1000000).toFixed(freqHz % 1000 === 0 ? 3 : 6)} MHz`;
  }
  if (unit === 'kHz' || (unit === 'auto' && freqHz >= 1000)) {
    return `${(freqHz / 1000).toFixed(freqHz % 1000 === 0 ? 0 : 3)} kHz`;
  }
  return `${freqHz} Hz`;
};

/**
 * Format a frequency (Hz) using the SAME conventions as the ATS Mini
 * firmware on-screen readout:
 *   FM       → MHz to 2 decimals   e.g. "106.00 MHz"
 *   LSB/USB/CW → kHz to 3 decimals e.g. "7150.125 kHz" (1 Hz resolution via BFO)
 *   AM (else)→ kHz, integer        e.g. "1521 kHz"     (firmware shows a fixed ".000")
 *
 * Using one canonical formatter keeps the top status panel, the tune
 * dialog and the memory list in agreement (G8PTN observation #1).
 */
const formatFrequencyForMode = (freqHz, mode) => {
  if (mode === 'FM') return `${(freqHz / 1000000).toFixed(2)} MHz`;
  if (isSsbMode(mode)) return `${(freqHz / 1000).toFixed(3)} kHz`;
  return `${Math.round(freqHz / 1000)} kHz`;
};

/**
 * Snap a frequency (Hz) to the radio's representable tuning grid for a mode.
 * The ATS Mini stores FM in 10 kHz units and AM in 1 kHz units,
 * so it physically cannot land between those grid points;
 * only SSB carries sub-kHz precision, in the BFO (1 Hz). Snapping the target
 * up-front keeps the requested, transmitted (`F<hz>`) and displayed values in
 * agreement — otherwise the firmware truncates sub-grid digits (e.g. an AM
 * request of 7038.5 kHz lands on 7038 while the UI rounds the label to 7039).
 */
const quantizeFreqForMode = (freqHz, mode) => {
  if (mode === 'FM') return Math.round(freqHz / 10000) * 10000;
  if (isSsbMode(mode)) return Math.round(freqHz); // 1 Hz via BFO
  return Math.round(freqHz / 1000) * 1000; // AM: 1 kHz
};

/**
 * Mode-specific "valid range" message for the frequency-entry popups
 * (G8PTN observation #2). Ranges are the firmware's band
 * table: VHF/FM is 6400–10800 (×10 kHz) = 64–108 MHz,
 * and the catch-all AM/SSB "ALL" band is 150–30000 kHz.
 */
const getValidRangeMessage = mode => {
  if (mode === 'FM') return t('tuning.validRangeFm');
  if (isSsbMode(mode)) {
    return t('tuning.validRangeSsb', { mode });
  }
  return t('tuning.validRangeAm');
};

/**
 * Format an Hz value as MHz with at least one decimal place, trimming
 * trailing-zero noise beyond that (G8PTN observation #4 — band ranges in
 * the memory editor must never collapse e.g. 7.0–7.3 MHz to "7-7 MHz").
 *   64000000  → "64.0"
 *   7300000   → "7.3"
 *   150000    → "0.15"
 *   1701000   → "1.701"
 */
const formatMHz = hz =>
  (hz / 1000000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '.0');

/**
 * Device-reported band name (+ frequency, to split the two "15M" bands) back
 * to a BAND_FREQUENCY_RANGES key — the inverse of toDeviceBandName().
 * @returns {string} The table key, or '' when the name is unknown.
 */
const bandKeyFromDevice = (deviceName, freqHz) => {
  const idx = findBandOrderIndex(deviceName, freqHz);
  return idx >= 0 ? BAND_ORDER[idx].key : '';
};

export default BAND_FREQUENCY_RANGES;
export {
  BAND_ORDER,
  bandHasMode,
  bandKeyFromDevice,
  findBandForFrequency,
  findBandOrderIndex,
  getBandRange,
  getBandRoute,
  getShortestBandRoute,
  getMatchingBands,
  toDeviceBandName,
  isFrequencyValid,
  formatFrequency,
  formatFrequencyForMode,
  quantizeFreqForMode,
  getValidRangeMessage,
  MAX_BAND_HOPS,
  formatMHz,
};
