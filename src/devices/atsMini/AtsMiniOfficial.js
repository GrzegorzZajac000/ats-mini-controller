// Official ATS Mini firmware (esp32-si4732/ats-mini).
//
// Delegates its wire parsing to the parsers that predate the device model
// rather than re-implementing them: `parseStatusLine` calls
// `src/functions/parseSerialLog.js` directly, and the family's shared
// `parseMemoryLine` (see AtsMiniDevice) uses the same regex this firmware
// has always used. This is what keeps the official wire behaviour from
// drifting from what shipped before this class existed — see the golden
// test in scripts/test-devices.mjs.
//
// Relative imports with an explicit `.js` extension throughout: reachable
// from the plain-Node suite (scripts/test-devices.mjs), which has no
// resolver for the `@/` alias.
import { AtsMiniDevice, ATS_MINI_MEMORY_SLOTS, ATS_MINI_MEMORY_FORMAT } from './AtsMiniDevice.js';
import commands from '../../const/commands.js';
import parseSerialLog from '../../functions/parseSerialLog.js';
import { getFirmwareType, supportsSetFrequency, getSetThemeCommandChar, supportsBinaryScreenshot, supportsMemoryNames } from '../../const/firmware.js';
import { FIRMWARE_DOCS_URL } from '../../const/site.js';
import config from '../../const/config.js';
import { SECTION_IDS } from '../sections.js';

// This firmware's dashboard, in the exact order src/app/[locale]/page.js
// used to render these panels: the main column top to bottom, then the
// memory sidebar, then the drawer panels. The order is load-bearing: the
// dashboard walker (src/features/controller/ControllerView/ControllerView.js) renders sections
// in list order.
const OFFICIAL_DASHBOARD = [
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

/**
 * Build the capabilities object for a specific (possibly unknown) firmware
 * version. `src/const/firmware.js` stays the single source of truth for
 * the 2.34 threshold — this only calls its exported helpers, it never
 * restates the version number.
 *
 * Version-dependent keys: `fastTune` (2.34+), `theme` (`'legacy'` below
 * 2.34, `'v234'` from 2.34), and `screenshot`/`screenshotCommand` (binary
 * `c` from 2.41, hex `C` before). Every other key is constant for this
 * firmware regardless of version.
 * @param {number|null} version - packed firmware version (e.g. 238 for
 *   2.38), or null/undefined when unknown.
 * @param {Readonly<Object>} commandMap
 * @returns {Readonly<Object>}
 */
function buildCapabilities(version, commandMap) {
  const firmwareType = getFirmwareType(version ?? null);
  const binaryScreenshot = supportsBinaryScreenshot(version ?? null);

  return Object.freeze({
    statusStream: 'csv15',
    fastTune: supportsSetFrequency(firmwareType),
    // 2.41+ always captures with `c`: the same BMP as raw bytes (108 866)
    // instead of hex text (~218 000 characters), so a capture moves half
    // the data. An unknown version stays on `C` until the first status
    // frame says otherwise.
    screenshot: binaryScreenshot ? 'binary-bmp' : 'hex',
    screenshotCommand: binaryScreenshot ? 'screenshotBinary' : 'screenshot',
    // Safety net for WireDecoder's binary accumulator if a transfer stalls.
    // Completion normally comes from the size in the BMP header. Longer
    // than useScreenshot's 6 s watchdog on purpose: a stall ends as an
    // "aborted" error rather than a truncated image. Constant, because the
    // decoder reads the baseline (version-less) capabilities.
    screenshotBinaryTimeoutMs: 10000,
    // Frozen separately from the outer Object.freeze() below — that call is
    // shallow, so without this a stray `capabilities.memory.slots = n` write
    // would silently stick (see scripts/test-devices.mjs's deep-freeze check).
    // `names`: 2.42+ stores a name per slot (supportsMemoryNames); unknown
    // version means no, because older firmware rejects the field.
    memory: Object.freeze({ slots: ATS_MINI_MEMORY_SLOTS, writable: true, format: ATS_MINI_MEMORY_FORMAT, names: supportsMemoryNames(version ?? null) }),
    theme: getSetThemeCommandChar(firmwareType) === '^' ? 'v234' : 'legacy',
    // This firmware stops its status stream on every screenshot, `C` and `c`
    // alike, so the capture path has to send `toggleLog` again afterwards
    // (see useScreenshot's restoreRemoteLogging). Stated explicitly rather
    // than assumed by every caller.
    screenshotDisablesLog: true,
    seek: 'emulated',
    spectrumScan: true,
    calibration: true,
    sleep: true,
    logToggle: commandMap.toggleLog,
  });
}

export class AtsMiniOfficial extends AtsMiniDevice {
  constructor() {
    super({
      id: 'official',
      label: 'Official (esp32-si4732/ats-mini)',
      docsUrl: FIRMWARE_DOCS_URL,
      defaultBaudRate: config.serial.defaultBaudRate,
      // Bare characters, no line terminator — the wire shape this firmware
      // has always used. Declared rather than left to Device's default so
      // the invariant is visible where the bytes are decided. `buildTune`'s
      // inline `F<hz>\r` is NOT this: that CR belongs to one command's
      // payload, not to every named command.
      terminator: '',
      commands,
      capabilities: buildCapabilities(null, commands),
      dashboard: OFFICIAL_DASHBOARD,
    });
  }

  resolveCapabilities(version) {
    return buildCapabilities(version, this.commands);
  }

  /**
   * Thin delegate to the existing 15-field parser — see the golden test
   * that compares this against parseSerialLog() directly.
   * @param {string} line
   * @returns {Object|null}
   */
  parseStatusLine(line) {
    return parseSerialLog(line);
  }

  /**
   * This firmware's (2.34+) absolute-frequency command: `F<hz>\r`. A
   * wire-format constant, not a computation — mirrors the payload built by
   * fastTuneFrequency() in src/functions/tuneToFrequency.js. `mode` is not
   * part of the wire format (hertz is mode-agnostic).
   * @param {number} freqHz
   * @param {string} [_mode]
   * @returns {string}
   */
  buildTune(freqHz, _mode) {
    return `${this.commands.setFrequency}${freqHz}\r`;
  }
}
