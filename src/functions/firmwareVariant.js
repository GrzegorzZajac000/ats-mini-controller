// Decides whether a firmware image is allowed to be written to the
// connected radio.
//
// The ATS Mini ships in hardware variants that differ ONLY in embedded
// PSRAM (OSPI 8MB vs QSPI 2MB); nothing in the firmware binaries
// distinguishes them — the bootloader and partition table are
// byte-identical across all three builds (see firmwareArchive.js's header
// comment). The PSRAM capacity read from the chip's eFuse is the only
// signal this app has for telling them apart, so this module is the gate
// that turns that reading, plus the variant an archive claims to be
// (parseFirmwareArchive's `variant`), into a match/mismatch/unknown
// verdict. Getting this wrong writes the wrong image and bricks the radio.
//
// `lilygo-t-embed` is a different board entirely, not a PSRAM variant — no
// eFuse reading may ever infer it (see PSRAM_CAP_TO_VARIANT below), and an
// archive claiming it is never a `match`, no matter what PSRAM was
// detected on the connected board.
//
// Relative imports with an explicit `.js` extension: this file is reached
// from the plain-Node suite (scripts/test-firmware.mjs) — see
// src/devices/registry.js's header comment for the same rule elsewhere.

/** @typedef {'ospi'|'qspi'|'lilygo-t-embed'} FirmwareVariant */
/** @typedef {{ status: 'match'|'mismatch'|'unknown', reason: string,
 *              detected: FirmwareVariant|null, requiresOverride: boolean }} VariantVerdict */

// The ESP32-S3 eFuse PSRAM capacity code, mapped to the firmware build
// that variant runs. Deliberately has no entry for 'lilygo-t-embed': that
// board is not distinguished by this eFuse field at all, so no code may
// ever map to it — see the module header comment.
export const PSRAM_CAP_TO_VARIANT = Object.freeze({ 1: 'ospi', 2: 'qspi' });

// User-facing label for each known PSRAM capacity code, shown verbatim
// next to the verdict so the user can see what the chip actually reported.
const PSRAM_CAP_LABEL = Object.freeze({ 1: '8MB (OSPI)', 2: '2MB (QSPI)' });

/**
 * Reads the PSRAM capacity off a chip's eFuse block and maps it to the
 * firmware variant that capacity implies. An unrecognised or absent
 * reading (cap 0, an unknown code, or a null efuse block) maps to `null`
 * rather than a guess — see PSRAM_CAP_TO_VARIANT's header comment for why
 * that boundary is deliberate.
 * @param {{ psramCap: number|null, psramVendor: string|null }} efuse
 * @returns {{ variant: FirmwareVariant|null, psramLabel: string|null }}
 */
export function detectVariantFromEfuse(efuse) {
  const { psramCap } = efuse;
  const variant = psramCap != null && psramCap in PSRAM_CAP_TO_VARIANT
    ? PSRAM_CAP_TO_VARIANT[psramCap]
    : null;
  const psramLabel = psramCap != null && psramCap in PSRAM_CAP_LABEL
    ? PSRAM_CAP_LABEL[psramCap]
    : null;
  return { variant, psramLabel };
}

/**
 * Decides whether `archiveVariant` is allowed to be written to a board
 * whose eFuse detection produced `detected`.
 *
 * Ordered rules, first match wins:
 *   1. no detection at all -> unknown, override required.
 *   2. the archive targets different hardware (T-Embed) -> unknown,
 *      override required. This rule comes BEFORE the equality check: an
 *      eFuse reading can never confirm T-Embed, so a T-Embed archive is
 *      never a `match` even if `detected === 'lilygo-t-embed'` were ever
 *      somehow passed in.
 *   3. detected and archive agree -> match, no override needed.
 *   4. otherwise -> mismatch, override required.
 *
 * Invariant: requiresOverride === (status !== 'match'). The UI reads only
 * `requiresOverride` to decide whether the flash button needs its override
 * checkbox, so the two must never disagree.
 * @param {FirmwareVariant|null} detected
 * @param {FirmwareVariant} archiveVariant
 * @returns {VariantVerdict}
 */
export function compareVariant(detected, archiveVariant) {
  if (detected === null) {
    return { status: 'unknown', reason: 'NOT_DETECTED', detected, requiresOverride: true };
  }
  if (archiveVariant === 'lilygo-t-embed') {
    return {
      status: 'unknown', reason: 'TEMBED_NEEDS_CONFIRMATION', detected, requiresOverride: true,
    };
  }
  if (detected === archiveVariant) {
    return {
      status: 'match', reason: 'MATCH', detected, requiresOverride: false,
    };
  }
  return {
    status: 'mismatch', reason: 'MISMATCH', detected, requiresOverride: true,
  };
}
