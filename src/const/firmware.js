/**
 * Firmware version utilities for ATS Mini.
 *
 * The device transmits its firmware version as a packed integer in every
 * serial-log line (e.g. 234 == 2.34). Several commands changed between
 * firmware revisions — most notably the "set theme" command went from
 * '!' (legacy) to '^' (firmware 2.34 and newer). Centralising the
 * detection here lets future firmware-gated features hang off the same
 * helper without re-scattering the threshold.
 */

export const FIRMWARE_TYPES = {
  LEGACY: 'legacy',     // firmware versions below 2.34
  V234_PLUS: 'v234+',   // firmware 2.34 and later
};

// Packed-integer threshold that matches the device wire format.
export const FIRMWARE_VERSION_V234 = 234;

// First official firmware with the binary screenshot command `c`: the same
// BMP as `C`, sent as raw bytes instead of hex text
// (v2.41, esp32-si4732/ats-mini#373).
export const FIRMWARE_VERSION_V241 = 241;

// First official firmware with memory slot names in the remote protocol:
// `#NN,BAND,FREQ,MODE,NAME` in and out (v2.42). See
// src/functions/memoryNames.js for the wire rules.
export const FIRMWARE_VERSION_V242 = 242;

// First official firmware that tunes SSB on a fixed 28 kHz grid: the status
// frame's frequency field is the grid point and the BFO field carries the
// rest, up to ±14000 Hz (v2.43). Its band table bump (VER_BANDS 72 -> 73) resets every saved band
// frequency, mode, step, bandwidth and SSB calibration once on first boot;
// memory slots are kept. Nothing on the wire changed: the app's
// `kHz * 1000 + BFO` already reads both layouts.
export const FIRMWARE_VERSION_V243 = 243;

// First official firmware with the dial-function setting: holding Volume in
// the menu switches the main-screen dial, and with it the remote R / r,
// between tuning and volume ("Dial: Volume", v2.49). The status frame does not say which; see src/services/dialGuard.js.
export const FIRMWARE_VERSION_V249 = 249;

/**
 * Map a raw packed-integer version to a firmware type tag.
 * @param {number|null|undefined} version
 * @returns {string|null} One of FIRMWARE_TYPES values, or null when unknown.
 */
export function getFirmwareType(version) {
  if (typeof version !== 'number' || Number.isNaN(version)) return null;
  return version >= FIRMWARE_VERSION_V234
    ? FIRMWARE_TYPES.V234_PLUS
    : FIRMWARE_TYPES.LEGACY;
}

/**
 * Pick the single-char command that pushes a theme string to the device.
 * Falls back to legacy '!' when firmware is unknown (safer for older units).
 */
export function getSetThemeCommandChar(firmwareType) {
  return firmwareType === FIRMWARE_TYPES.V234_PLUS ? '^' : '!';
}

/**
 * Whether the connected firmware supports the `F<hz>\r` set-frequency
 * command. v2.34+ only; unknown firmware is treated as legacy so the
 * step-cascade tuner stays the safe default.
 */
export function supportsSetFrequency(firmwareType) {
  return firmwareType === FIRMWARE_TYPES.V234_PLUS;
}

/**
 * Whether the connected official firmware has the binary screenshot command
 * `c` (2.41+). Takes the packed version, not a firmware type: the types only
 * split at 2.34. Unknown version means no — 2.40 and older ignore `c`
 * silently, so a wrong guess would leave the capture waiting for nothing.
 * @param {number|null|undefined} version
 * @returns {boolean}
 */
export function supportsBinaryScreenshot(version) {
  return typeof version === 'number' && version >= FIRMWARE_VERSION_V241;
}

/**
 * Whether the connected official firmware takes and reports memory slot names
 * (2.42+). Unknown version means no: before 2.42 a name field is an error.
 * @param {number|null|undefined} version
 * @returns {boolean}
 */
export function supportsMemoryNames(version) {
  return typeof version === 'number' && version >= FIRMWARE_VERSION_V242;
}

/**
 * Whether installing this official firmware resets the radio's saved band
 * settings (frequency, mode, step, bandwidth, SSB calibration) when the
 * radio runs 2.42 or older: true from 2.43, which changed the band table
 * format. Unknown version means no — the installer then says nothing rather
 * than warn about an archive it cannot read.
 * @param {number|null|undefined} version packed archive version (243 = 2.43)
 * @returns {boolean}
 */
export function resetsBandSettings(version) {
  return typeof version === 'number' && version >= FIRMWARE_VERSION_V243;
}

/**
 * Whether the connected official firmware can set its dial to volume (2.49+),
 * so that R / r may change the volume instead of the frequency.
 * @param {number|null|undefined} version
 * @returns {boolean}
 */
export function hasDialFunction(version) {
  return typeof version === 'number' && version >= FIRMWARE_VERSION_V249;
}

/**
 * Format packed integer as the conventional "X.YY" label.
 */
export function formatFirmwareVersion(version) {
  if (typeof version !== 'number' || Number.isNaN(version)) return null;
  return (version / 100).toFixed(2);
}
