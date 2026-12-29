// App code, written for ATS Mini Controller (2026).
//
// The RTL stick's HF-path rules as pure functions: which sticks are a
// Blog V4, the frequency the stick tunes for an antenna frequency, the
// direct-sampling branch below the tuner floor, whether a centre is
// reachable at all, the lowest centre the current path reaches, and the HF
// mode a change may set. Moved out of SdrService (isV4Stick, stickHzFor,
// directMethodFor, canCentreOn, lowestCentreHz, setHfMode's coercion), whose
// methods keep their names and become calls into these.
// tests/unit/sdrRtlsdrPaths.test.js runs a golden table through both.
//
// `settings` is the stick's settings object (only `hfMode` and
// `converterOffsetMhz` are read); `v4` is the caller's verdict, because the
// connect decides it from the USB strings before the tuner is known.
//
// Light like rtlsdrCapabilities.js: tuning.js numbers, the Blog V4 identity
// (tuner/blogV4.js, no imports), the generic converter map. Never the tuner
// driver.

import { DIRECT_SAMPLING_MAX_HZ } from '../../tuning.js';
import { isBlogV4LiteStrings, isBlogV4Strings } from '../../tuner/blogV4.js';
import { displayToDevice, offsetHzFromMhz } from '../frequencyMap.js';
import { HF_MODES, isV4Device, isV4LiteDevice } from './rtlsdrCapabilities.js';

export { HF_MODES, isV4Device, isV4LiteDevice };

/** The V4 strings of a USBDevice (exact, case-sensitive): the pre-start verdict, before the tuner is known. */
export function isV4Strings(usbDevice) {
  return isBlogV4Strings(usbDevice);
}

/** The V4L strings of a USBDevice (exact; never the V4's): the pre-start verdict. */
export function isV4LiteStrings(usbDevice) {
  return isBlogV4LiteStrings(usbDevice);
}

/**
 * The settings the HF rules below read for a stick: as stored, except on a
 * Blog V4L, whose HF path is not supported yet (basic support): every rule
 * sees HF off there (the tuner from 24 MHz up, never direct sampling, never
 * an upconverter), whatever the profile holds. The stored value is left
 * alone, so a later V4L HF path finds the user's choice.
 */
export function hfRuleSettings(settings, v4l) {
  return v4l ? { ...settings, hfMode: 'off' } : settings;
}

export function isHfMode(mode) {
  return HF_MODES.includes(mode);
}

/**
 * Display (antenna) Hz → the frequency the stick tunes: only an external
 * converter's shift. A V4's own upconverter is the tuner's business (below
 * 28.8 MHz the R828D tunes RF + 28.8 MHz itself and reports RF), so adding
 * it here too would double-offset HF.
 */
export function stickHzFor(settings, displayHz) {
  return displayToDevice(displayHz, settings?.converterOffsetMhz);
}

/**
 * The sampling branch the engine should engage below the tuner floor:
 * 'off' (never), 'i' or 'q'. The engine engages it per tune; this only
 * picks the branch. A V4 always resolves 'off' (direct sampling receives
 * nothing on a V4). HF auto is the Q branch at every frequency: measured
 * on the real stick (R820T), 2026-10-16,
 * the I branch was dead (only clock spurs) and Q live, so the old split
 * (I below 5 MHz) received nothing on MW, LW, 160 m or 80 m. Direct
 * sampling I stays a manual choice. With no split left, centerHz does not
 * decide the branch (kept for the callers, which pass the centre they tune).
 */
export function directMethodFor(settings, centerHz, v4) {
  if (v4) return 'off';
  const mode = settings?.hfMode;
  if (mode === 'directI') return 'i';
  if (mode === 'directQ' || mode === 'auto') return 'q';
  return 'off';
}

/**
 * Whether the stick can centre on displayHz with the current HF path: at or
 * above the R8xx floor (24 MHz on the stick) always; below it only through
 * a V4's upconverter (HF auto) or direct sampling. Elsewhere the tuner
 * refuses the frequency.
 */
export function canCentreOn(settings, displayHz, v4) {
  if (stickHzFor(settings, displayHz) >= DIRECT_SAMPLING_MAX_HZ) return true;
  if (v4) return settings?.hfMode === 'auto';
  return directMethodFor(settings, displayHz, false) !== 'off';
}

/** The lowest display centre the current path reaches: the tuner floor through any converter. */
export function lowestCentreHz(settings) {
  return Math.max(0, DIRECT_SAMPLING_MAX_HZ + offsetHzFromMhz(settings?.converterOffsetMhz));
}

/**
 * The HF mode a change may set, or null for a mode the service refuses.
 * Direct sampling is pointless on a V4 (its Q branch is not wired): the UI
 * hides those options, and a stale value coerces back to auto.
 */
export function coerceHfMode(mode, v4, v4l = false) {
  if (!isHfMode(mode)) return null;
  // A V4L has the tuner path only (basic support): any HF path is that.
  if (v4l) return 'off';
  if (v4 && (mode === 'directI' || mode === 'directQ')) return 'auto';
  return mode;
}
