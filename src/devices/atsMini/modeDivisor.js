// Shared "display units" divisor for the `F<value>` wire format, used by
// AtsMiniMonster.buildTune (10 kHz units on FM, kHz elsewhere — see its own
// doc comment). Berndt no longer has a caller: its buildTune returns null
// unconditionally, because `F` exists only in the BLE image and its argument
// scaling was never established. Kept as one definition so a second caller
// inherits the rule rather than restating it: an unresolved mode must REFUSE rather
// than fall through to the AM/kHz divisor — falling through silently
// produces a value ten times too large for FM.
//
// Relative imports with an explicit `.js` extension: this module is
// reachable from a plain-Node test script (scripts/test-devices.mjs), which
// has no resolver for the `@/` alias. See AtsMiniOfficial.js for the
// established pattern.

// The only modes this app ever names (see src/const/regex.js's mode capture
// and config.js's nonFmModes) — anything else, including `null`/`undefined`
// (an unresolved mode), is unknown, and a caller must refuse rather than
// guess a divisor for it.
export const KNOWN_TUNE_MODES = ['FM', 'AM', 'LSB', 'USB'];

/**
 * @param {string|null|undefined} mode
 * @returns {number|null} The display-units divisor for `mode`, or `null` if
 *   `mode` is not one of KNOWN_TUNE_MODES — refuse, do not guess.
 */
export function displayUnitsDivisorFor(mode) {
  if (!KNOWN_TUNE_MODES.includes(mode)) return null;
  return mode === 'FM' ? 10000 : 1000;
}
