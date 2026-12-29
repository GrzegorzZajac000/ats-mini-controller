// App code, written for ATS Mini Controller (2026).
//
// What an RTL-SDR stick can do, as the SourceCapabilities descriptor of
// ../capabilities.js. Two forms: RTLSDR_STATIC_CAPABILITIES, before a stick is open
// (the connect card, the idle Source panel, the lost state; the hook
// useSdrCapabilities() falls back to it), and rtlsdrCapabilities(), for the
// open stick once its USB strings and tuner are known.
//
// Light on purpose: it imports only numbers from ../../tuning.js and the
// Blog V4 identity from ../../tuner/blogV4.js, which has no imports itself.
// The tuner driver (r820t.js, r8xx-base.js, ~27 KB raw) and the RTL2832U
// arrive with the radio on the first connect; anything that imports them
// here lands in every SDR chunk before a stick is plugged in
// (tests/unit/sdrDriverBoundary.test.js). The sample rates and the scan
// settle are written out below for the same reason (config.js and the scan
// engine stay out); tests/unit/sdrSourceCapabilities.test.js pins them
// equal to config.sdr and SCAN_SETTLE_MS.

import {
  DIRECT_SAMPLING_MAX_HZ,
  GAIN_MAX_DB,
  GAIN_MIN_DB,
  MAX_TUNE_HZ,
  TUNER_BW_OPTIONS_HZ,
  USB_TEST_RATES_HZ,
  USB_TEST_SECONDS_PER_RATE,
} from '../../tuning.js';
import {
  BLOG_V4_UPCONVERTER_HZ, BLOG_V4L_TUNER_NAME, isBlogV4LiteStrings, isBlogV4Strings,
} from '../../tuner/blogV4.js';

export const RTLSDR_DRIVER_ID = 'rtlsdr';

// The name a stick without a USB product string goes by (the service's
// deviceInfo, the paired list, the media title).
export const RTLSDR_FALLBACK_LABEL = 'RTL-SDR';

// The RTL2832U rates the Source panel offers (config.sdr.sampleRates), the
// default and the rate above which the panel warns that the stick may drop
// samples (config.sdr.unstableAbove).
export const RTLSDR_SAMPLE_RATES = Object.freeze([
  250000, 960000, 1024000, 1200000, 1440000, 1536000, 1800000,
  1920000, 2048000, 2400000, 2560000, 2880000, 3200000,
]);
// 1.8 MS/s: measured stable on the real stick.
export const RTLSDR_DEFAULT_SAMPLE_RATE = 1800000;
export const RTLSDR_UNSTABLE_ABOVE_HZ = 2560000;

// Stream dropped after a hop: PLL lock plus the FIFO refill (the scan
// engine's SCAN_SETTLE_MS).
export const RTLSDR_RETUNE_SETTLE_MS = 20;

// The config EEPROM the device-info dialog reads (RTL2832U#readEeprom).
export const RTLSDR_EEPROM_BYTES = 256;

// The HF paths the service knows (SdrService#setHfMode), in the Source
// select's order: 'auto' (a V4's upconverter, else direct sampling below the
// tuner floor), the two direct-sampling branches, an external converter and
// none. A Blog V4 offers no direct sampling: its Q branch is not wired.
export const HF_MODES = Object.freeze(['auto', 'directI', 'directQ', 'converter', 'off']);
const V4_HF_OPTIONS = Object.freeze(['auto', 'converter', 'off']);
// A Blog V4L: no HF path yet (basic support, see isV4LiteDevice), so the one
// option is the tuner path and the Source row says why.
const V4L_HF_OPTIONS = Object.freeze(['off']);

// The Advanced gain rows: the R8xx LNA, mixer and VGA codes, 0–15 each, with
// the factory defaults of a new stick's profile.
const STAGES = Object.freeze([
  Object.freeze({ id: 'lna', labelKey: 'advanced.lna', kind: 'steps', min: 0, max: 15, step: 1, defaultValue: 11 }),
  Object.freeze({ id: 'mixer', labelKey: 'advanced.mixer', kind: 'steps', min: 0, max: 15, step: 1, defaultValue: 10 }),
  Object.freeze({ id: 'vga', labelKey: 'advanced.vga', kind: 'steps', min: 0, max: 15, step: 1, defaultValue: 8 }),
]);

const GAIN = Object.freeze({
  auto: true,
  // The composite slider's 0.1 dB step; the tuner takes the nearest step it has.
  manual: Object.freeze({ minDb: GAIN_MIN_DB, maxDb: GAIN_MAX_DB, stepDb: 0.1 }),
  stages: STAGES,
});

const TOOLS = Object.freeze({
  usbTest: Object.freeze({ ratesHz: Object.freeze([...USB_TEST_RATES_HZ]), secondsPerRate: USB_TEST_SECONDS_PER_RATE }),
  eeprom: Object.freeze({ bytes: RTLSDR_EEPROM_BYTES }),
  tunerFilter: true,
  calibrate: true,
});

const BANDWIDTH = Object.freeze({ optionsHz: Object.freeze([...TUNER_BW_OPTIONS_HZ]) });

/**
 * A Blog V4 (upconverter HF, TCXO, the notch row): its exact USB strings AND
 * an R828D, the service's isV4Stick() rule. The strings alone also match
 * sticks with no upconverter, and before start the tuner is unknown, so this
 * is false then.
 * @param {{ tuner?: string|null, manufacturer?: string|null, label?: string|null }|null} deviceInfo
 */
export function isV4Device(deviceInfo) {
  if (!deviceInfo || deviceInfo.tuner !== 'R828D') return false;
  return isBlogV4Strings({ manufacturerName: deviceInfo.manufacturer, productName: deviceInfo.label });
}

/**
 * A Blog V4L (basic support): its exact USB strings AND
 * the tuner its identity names R828S (rtlsdrIdentity.js#describeDevice, from
 * the R820T-alike the probe finds at 0x34), or no tuner known yet (before
 * start, when the strings are all there is: the HF rules stay off from the
 * first centre on). Its own flag, never isV4Device: the V4's input mux,
 * GPIO5 and upconverter rules must never run for it. Every HF rule sees
 * the path off on a V4L (the tuner from 24 MHz up); its HF mux, GPIO5 and
 * VCO reference wait for a user's hardware report.
 * @param {{ tuner?: string|null, manufacturer?: string|null, label?: string|null }|null} deviceInfo
 */
export function isV4LiteDevice(deviceInfo) {
  if (!deviceInfo) return false;
  if (deviceInfo.tuner != null && deviceInfo.tuner !== BLOG_V4L_TUNER_NAME) return false;
  return isBlogV4LiteStrings({ manufacturerName: deviceInfo.manufacturer, productName: deviceInfo.label });
}

/**
 * What the HF setting reaches, in display (antenna) Hz, ascending. The same
 * rule as rtlsdrPaths.js#canCentreOn (pinned there over a frequency grid):
 * the R8xx floor (24 MHz on the stick) and up through the main input; below
 * it a V4's upconverter for 'auto' (on the RF it carries, below 28.8 MHz),
 * or on other sticks direct sampling ('auto': the Q branch, as
 * directMethodFor picks; or the branch chosen). Every edge is the stick's
 * (device) Hz moved onto the antenna by an external converter's offset, so
 * the HF path depends on what the stick tunes, never on the antenna
 * frequency alone; nothing goes below 0 Hz. The top is the app's tuning clamp (MAX_TUNE_HZ), as everywhere.
 */
export function rangesFor({ v4 = false, hfMode = 'auto', converterOffsetMhz = 0 } = {}) {
  // The service's own arithmetic (stickHzFor), so a fractional offset lands on the same Hz.
  const offsetHz = (converterOffsetMhz || 0) * 1e6;
  const floorHz = Math.max(0, DIRECT_SAMPLING_MAX_HZ + offsetHz);
  // The stick's 0 Hz on the antenna: below it the stick would tune negative Hz.
  const bottomHz = Math.max(0, offsetHz);
  const ranges = [];
  const add = (fromHz, toHz, path) => {
    const from = Math.max(0, Math.ceil(fromHz));
    const to = Math.min(MAX_TUNE_HZ, Math.ceil(toHz) - 1);
    if (to >= from) ranges.push(path ? { fromHz: from, toHz: to, path } : { fromHz: from, toHz: to });
  };
  if (v4) {
    if (hfMode === 'auto') {
      // The tuner switches the upconverter on below 28.8 MHz of RF.
      const upTopHz = BLOG_V4_UPCONVERTER_HZ + offsetHz;
      add(bottomHz, upTopHz, 'upconverter');
      add(upTopHz, MAX_TUNE_HZ + 1);
      return ranges;
    }
  } else if (hfMode === 'auto') {
    // Auto is the Q branch below the floor (rtlsdrPaths.js#directMethodFor).
    add(bottomHz, floorHz, 'directQ');
  } else if (hfMode === 'directI' || hfMode === 'directQ') {
    add(bottomHz, floorHz, hfMode);
  }
  add(floorHz, MAX_TUNE_HZ + 1);
  return ranges;
}

/** The HF choices for the Source select (no direct sampling on a V4; the tuner path alone on a V4L). */
export function hfOptionsFor(v4, v4l = false) {
  if (v4l) return V4L_HF_OPTIONS;
  return v4 ? V4_HF_OPTIONS : HF_MODES;
}

// The HF row of each kind of stick; a V4L's says the path is not there yet.
const HF_V4 = Object.freeze({ options: V4_HF_OPTIONS, upconverterHz: BLOG_V4_UPCONVERTER_HZ });
const HF_OTHER = Object.freeze({ options: HF_MODES, upconverterHz: null });
const HF_V4L = Object.freeze({ options: V4L_HF_OPTIONS, upconverterHz: null, unavailable: 'notYet' });

const freezeRanges = ranges => Object.freeze(ranges.map(r => Object.freeze(r)));

function build({ label, chip, basicMode, v4, v4l, biasTForced, hfMode, converterOffsetMhz }) {
  return Object.freeze({
    driverId: RTLSDR_DRIVER_ID,
    transport: 'webusb',
    label,
    chip,
    basicMode,
    // Basic mode streams the spectrum and records, but neither tunes nor
    // sets gain (the tuner is unknown).
    tunable: !basicMode,
    ranges: freezeRanges(rangesFor({ v4, hfMode, converterOffsetMhz })),
    maxTuneHz: MAX_TUNE_HZ,
    sampleRates: RTLSDR_SAMPLE_RATES,
    defaultSampleRate: RTLSDR_DEFAULT_SAMPLE_RATE,
    unstableAboveHz: RTLSDR_UNSTABLE_ABOVE_HZ,
    sampleFormat: 'cu8',
    retuneSettleMs: RTLSDR_RETUNE_SETTLE_MS,
    dcSpike: true,
    gain: GAIN,
    hf: v4l ? HF_V4L : (v4 ? HF_V4 : HF_OTHER),
    // GPIO0 on every RTL stick; a SMArTee wires it on with no GPIO behind it.
    biasT: Object.freeze({ forced: biasTForced ?? null }),
    ppm: true,
    digitalAgc: true,
    bandwidth: BANDWIDTH,
    // Both Blog sticks carry a TCXO; the notch row rides with the V4's
    // upconverter (hf.upconverterHz), the V4L has none.
    tcxo: v4 || v4l,
    tools: TOOLS,
    // A live stick: no transport controls.
    playback: null,
  });
}

// The service asks again on every settings snapshot, and a fresh object each
// time would re-render every panel: the same inputs give the same object.
// A handful of entries covers a session (one stick, a few HF settings).
const MEMO_LIMIT = 16;
const memo = new Map();

function inputsOf(deviceInfo, settings) {
  const v4l = isV4LiteDevice(deviceInfo);
  return {
    label: deviceInfo?.label || RTLSDR_FALLBACK_LABEL,
    chip: deviceInfo?.tuner || null,
    basicMode: Boolean(deviceInfo?.basicMode),
    v4: isV4Device(deviceInfo),
    v4l,
    biasTForced: deviceInfo?.biasTForced === 'hardwired' ? 'hardwired' : null,
    // As stored: an unknown mode reaches what the service's canCentreOn
    // gives it, the main input only (loadProfile never leaves one).
    // A V4L has no HF path yet: its ranges are the tuner's, whatever is stored.
    hfMode: v4l ? 'off' : (settings?.hfMode === undefined ? 'auto' : String(settings.hfMode)),
    converterOffsetMhz: Number.isFinite(settings?.converterOffsetMhz) ? settings.converterOffsetMhz : 0,
  };
}

/**
 * The open stick's capabilities (or, with no device info, the static ones).
 * Reads only the identity (label, tuner, basic mode, the hard-wired bias-T)
 * and the two settings that move `ranges` (hfMode, converterOffsetMhz).
 * @param {Object|null} deviceInfo SdrService#deviceInfo
 * @param {Object|null} settings   the stick's settings
 * @returns {import('../capabilities.js').SourceCapabilities} frozen, the same object for the same inputs
 */
export function rtlsdrCapabilities(deviceInfo, settings) {
  const inputs = inputsOf(deviceInfo, settings);
  const key = JSON.stringify(inputs);
  if (key === STATIC_KEY) return RTLSDR_STATIC_CAPABILITIES;
  let caps = memo.get(key);
  if (!caps) {
    if (memo.size >= MEMO_LIMIT) memo.delete(memo.keys().next().value);
    caps = build(inputs);
    memo.set(key, caps);
  }
  return caps;
}

// Before a stick is open: a classic (non-V4) stick on HF auto, no converter.
// Kept out of the memo, so no eviction can ever replace it.
const STATIC_INPUTS = inputsOf(null, null);
const STATIC_KEY = JSON.stringify(STATIC_INPUTS);
/** @type {import('../capabilities.js').SourceCapabilities} */
export const RTLSDR_STATIC_CAPABILITIES = build(STATIC_INPUTS);
