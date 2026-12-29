// ATS Mini Monster firmware (Ho52198/ats-mini-monster).
//
// A superset fork of the official firmware: every command it inherits keeps
// its official meaning, plus a wider 18-field status frame and three extra
// remote commands (slot recall, direct parameter set, an options dump). This
// is the one place in the device hierarchy where a variant extends a sibling
// variant rather than the family directly: Monster is official plus a few overrides, so real inheritance
// applies where it used to be simulated by re-declaring a command map.
//
// `AtsMiniOfficial`'s own constructor takes no config (it always builds the
// official device), so this class calls `super()` and then overwrites the
// identity/config fields (id, label, docsUrl, commands, capabilities) with
// its own — safe because the instance is not frozen until the registry
// freezes it after construction completes. `parseStatusLine`, `buildTune`
// and `resolveCapabilities` are overridden as ordinary methods instead:
// Device's constructor resolves each contract method through the full
// prototype chain BEFORE either constructor body runs its own code, so the
// copy-onto-instance step already picks up these overrides.
//
// Relative imports with an explicit `.js` extension throughout: reachable
// from the plain-Node suite (scripts/test-devices.mjs), which has no
// resolver for the `@/` alias.
import { AtsMiniOfficial } from './AtsMiniOfficial.js';
import { ATS_MINI_MEMORY_SLOTS, ATS_MINI_MEMORY_FORMAT } from './AtsMiniDevice.js';
import { displayUnitsDivisorFor } from './modeDivisor.js';
import parseSerialLog from '../../functions/parseSerialLog.js';
import config from '../../const/config.js';
import { SECTION_IDS } from '../sections.js';

// Monster's status line: `<version>M,` followed by the same 14 fields
// official's `regex.serialLog` captures after its own version field
// (frequency..seqNum), then three Monster-only trailing fields
// (brightness, menuState, menuItem). Field-for-field this is official's
// `regex.serialLog` with a literal `M` spliced after the version and three
// more groups appended — see the shared capture groups 2-15 below, which
// line up 1:1 with regex.serialLog's own groups 1-14.
const MONSTER_STATUS_LINE =
  /^(\d+)M,(\d+),(-?\d+),(-?\d+),([^,]+),(FM|AM|LSB|USB),([^,]+),([^,]+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+\.?\d*),(\d+),(-?\d+),(-?\d+),([^,]*)$/m;

/**
 * Monster's own command map. Cannot be `src/const/commands.js` itself (the
 * official variant's map) even though every character below but one is
 * identical, because the two represent different firmware binaries that
 * merely happen to agree today. Spelling it out here means a future change
 * to official's map can never silently drag Monster along.
 *
 * `setTheme` is '!', deliberately NOT following official's own '!' default
 * by reference: on Monster, `^` is permanently repurposed as "dump dropdown
 * dependency rules" and must never be sent for a theme write, unlike
 * official firmware 2.34+, which switches to `^`. Writing '!' explicitly
 * here means that fact survives even if official's default ever changes.
 */
const MONSTER_COMMANDS = Object.freeze({
  left: 'r',
  right: 'R',
  ok: 'e',
  volumeUp: 'V',
  volumeDown: 'v',
  nextBand: 'B',
  previousBand: 'b',
  nextMode: 'M',
  previousMode: 'm',
  nextStep: 'S',
  previousStep: 's',
  nextBandwidth: 'W',
  previousBandwidth: 'w',
  agcUp: 'A',
  agcDown: 'a',
  backlightUp: 'L',
  backlightDown: 'l',
  calibrationUp: 'I',
  calibrationDown: 'i',
  sleepOn: 'O',
  sleepOff: 'o',
  toggleLog: 't',
  screenshot: 'C',
  showMemorySlots: '$',
  themeEditor: 'T',
  getTheme: '@',
  setTheme: '!',
  encoderShortPress: 'E',
  setFrequency: 'F',
  // Monster-only: recall a memory slot in one command (`*<n>`) instead of
  // the button-press cascade the official device needs. See
  // buildSlotRecall below.
  recallSlot: '*',
  // Not wired to any consumer yet, but the domain-facts table both this
  // file and Berndt's cite lists this command for Monster too (and Berndt
  // already has it) — matching the documented firmware is the point.
  listOptions: '?',
});

/**
 * Monster's capabilities. Unlike the official device, none of these vary by
 * firmware version — Monster's `resolveCapabilities()` always returns this
 * same frozen object, deliberately. Most tellingly, `fastTune` is a literal
 * `true` even though Monster reports a packed version integer (233 ==
 * "2.33") that official's version helper would call LEGACY: that helper
 * encodes a threshold from the OFFICIAL firmware's history and has nothing
 * to say about a different binary. Deriving Monster's capabilities from it
 * would turn fast tuning off for a firmware that has always supported it.
 */
const MONSTER_CAPABILITIES = Object.freeze({
  statusStream: 'csv18m',
  fastTune: true,
  screenshot: 'hex',
  // Frozen separately from the outer Object.freeze() below — that call is
  // shallow, so without this a stray `capabilities.memory.slots = n` write
  // would silently stick (see scripts/test-devices.mjs's deep-freeze check).
  // No slot names: Monster forked 2.33 and reports that baseline, not 2.42.
  memory: Object.freeze({ slots: ATS_MINI_MEMORY_SLOTS, writable: true, format: ATS_MINI_MEMORY_FORMAT, names: false }),
  // Always 'legacy': Monster never uses '^' for a theme write (see the
  // commands map comment above), regardless of reported version.
  theme: 'legacy',
  seek: 'emulated',
  spectrumScan: true,
  calibration: true,
  sleep: true,
  // Same as official: the status stream stops while a hex screenshot is in
  // flight, so the capture path re-sends `toggleLog` afterwards (see
  // useScreenshot's restoreRemoteLogging).
  screenshotDisablesLog: true,
  // Monster adds `=<param>,<value>` direct parameter set — see
  // buildDirectSet below.
  directSet: true,
  logToggle: MONSTER_COMMANDS.toggleLog,
});

// Monster's dashboard. Today's page renders the identical set of panels in
// the identical order for both official and Monster — capabilities differ
// (Monster's are all version-independent), but nothing about which panels
// SHOW varies between the two. Declared independently rather than reusing
// OFFICIAL_DASHBOARD, matching MONSTER_COMMANDS/MONSTER_CAPABILITIES above:
// a future change to official's layout must not silently drag Monster's
// along.
const MONSTER_DASHBOARD = [
  { id: SECTION_IDS.CONNECTION },
  { id: SECTION_IDS.DISPLAY },
  { id: SECTION_IDS.TUNE },
  { id: SECTION_IDS.CONTROLS },
  { id: SECTION_IDS.TERMINAL },
  { id: SECTION_IDS.MEMORY },
  { id: SECTION_IDS.PROPAGATION },
  { id: SECTION_IDS.AUDIO },
  { id: SECTION_IDS.LOGBOOK },
];

// Monster-only direct-parameter-set wire prefix. Not named in
// `MONSTER_COMMANDS` (like the family's `buildMemoryWrite`, whose `#` prefix
// is also a bare wire constant rather than a commands-map entry) because it
// is not a single action but a family of writes distinguished by `param`.
const DIRECT_SET_PREFIX = '=';

// Monster's reply to the detector's '?' probe: an option dump, captured
// verbatim from a Monster radio. Recognising the WHOLE dump and not just its
// first line is what keeps a Monster from being misnamed — on the radio that
// produced this capture, PSRAM had failed to initialise, no status frame
// ever arrived, and the marker line was not the first thing read, so the
// detector fell through to its other branch and announced Berndt.
//
// The `[current: …]` suffix is the load-bearing part: it appears on four of
// these lines and on nothing any other known firmware emits.
export const MONSTER_OPTION_DUMP_MARKERS = Object.freeze([
  'Available options:',
]);

export const MONSTER_OPTION_DUMP_RES = Object.freeze([
  /^Bands:\s*\S/,
  /^Modes:\s.*\[current:\s/,
  /^Steps:\s.*\[current:\s/,
  /^BW:\s.*\[current:\s/,
  /^AGC:\s.*\[current:\s/,
]);

export class AtsMiniMonster extends AtsMiniOfficial {
  constructor() {
    super();
    this.id = 'monster';
    this.label = 'Monster (Ho52198/ats-mini-monster)';
    this.docsUrl = 'https://github.com/Ho52198/ats-mini-monster';
    this.defaultBaudRate = config.serial.defaultBaudRate;
    // Bare characters, no line terminator — same wire shape as official.
    // Restated here rather than inherited, matching MONSTER_COMMANDS: the
    // two firmwares merely happen to agree today.
    this.terminator = '';
    this.commands = MONSTER_COMMANDS;
    this.capabilities = MONSTER_CAPABILITIES;
    this.dashboard = Object.freeze(MONSTER_DASHBOARD.map(section => Object.freeze({ ...section })));
  }

  /**
   * Capabilities never vary by version (see MONSTER_CAPABILITIES' doc
   * comment above), so both the baseline and resolveCapabilities() are the
   * same frozen object.
   * @returns {Readonly<Object>}
   */
  resolveCapabilities() {
    return MONSTER_CAPABILITIES;
  }

  /**
   * Parse an 18-field Monster status frame. Delegates the 14 fields shared
   * with the official 15-field frame (frequency..seqNum) to the same
   * `parseSerialLog()` AtsMiniOfficial delegates to, by reassembling them
   * into an official-shaped 15-field line (version without its `M` suffix,
   * then the matched groups verbatim) before handing it off. This is what
   * keeps the two devices' shared columns from silently drifting apart.
   * @param {string} line
   * @returns {Object|null}
   */
  parseStatusLine(line) {
    const match = line.match(MONSTER_STATUS_LINE);
    if (!match) return null;

    const sharedLine = [match[1], ...match.slice(2, 16)].join(',');
    const shared = parseSerialLog(sharedLine);
    if (!shared) return null;

    return {
      ...shared,
      brightness: parseInt(match[16], 10),
      menuState: parseInt(match[17], 10),
      menuItem: match[18] || null,
    };
  }

  /**
   * Monster's absolute-frequency command. Unlike the official firmware's
   * `F<hz>\r`, Monster's `F` takes DISPLAY units and no trailing `\r`
   * (Monster reads the integer directly): 10 kHz units on FM, kHz
   * elsewhere. Sending the official hertz form returns "Error: Out of
   * range" on the device — this divide is a wire-format requirement, not a
   * rounding nicety.
   *
   * Refuses (returns `null`) for an unresolved/unrecognised mode rather
   * than guessing a divisor — the SAME rule AtsMiniBerndt's buildTune
   * enforces (see modeDivisor.js's own header comment for the incident
   * this closes: without it, `buildTune(freqHz, null)` silently fell
   * through to the AM/kHz divisor, producing a value ten times too large
   * for FM).
   * @param {number} freqHz
   * @param {string|null} mode
   * @returns {string|null}
   */
  buildTune(freqHz, mode) {
    const divisor = displayUnitsDivisorFor(mode);
    if (divisor == null) return null;
    return `${this.commands.setFrequency}${Math.round(freqHz / divisor)}`;
  }

  /**
   * Recall a memory slot in one command, replacing the official device's
   * button-press cascade.
   * @param {number} slotNumber
   * @returns {string}
   */
  buildSlotRecall(slotNumber) {
    return `${this.commands.recallSlot}${slotNumber}`;
  }

  /**
   * Direct parameter set: `=<param>,<value>` sets band/mode/step/bandwidth/
   * AGC in one command instead of repeated button presses. `param` is one
   * of `B` (band), `M` (mode), `S` (step), `W` (bandwidth), `A` (AGC).
   * @param {'B'|'M'|'S'|'W'|'A'} param
   * @param {string|number} value
   * @returns {string}
   */
  buildDirectSet(param, value) {
    return `${DIRECT_SET_PREFIX}${param},${value}`;
  }
}
