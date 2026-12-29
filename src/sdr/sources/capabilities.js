// App code, written for ATS Mini Controller (2026).
//
// What an IQ source can do, as plain frozen data. The
// service publishes one descriptor per open source in its settings snapshot
// and every SDR panel gates its rows and ranges on it, instead of naming the
// RTL2832U, an R8xx tuner or a Blog V4. No functions inside, so the object
// rides the store snapshot and a test can write one as a literal.
//
// Descriptors are built once per open and again only when an input changes
// (the HF setting moves `ranges`): a fresh object per 'sdrSettings' would
// re-render every panel (tests/unit/sdrPerf.test.js counts them).
//
// No imports, on purpose: this file is the vocabulary, and the drivers, the
// service and the UI all read it.

/**
 * @typedef {'cu8'|'cs8'|'cs16'|'cf32'} SampleFormat
 *   Native interleaved I/Q as SigMF names it (unsigned 8, signed 8, signed 16 LE, float 32 LE).
 *
 * @typedef {Object} FrequencyRange
 * @property {number} fromHz   display (antenna) Hz, inclusive
 * @property {number} toHz     inclusive
 * @property {string} [path]   the HF path that reaches it ('upconverter', 'directI', 'directQ'); absent = the main input
 *
 * @typedef {Object} GainStage
 * @property {string} id                     'lna' | 'mixer' | 'vga' | 'amp' | …
 * @property {string} labelKey               its label, a key in the SdrSource namespace
 * @property {'steps'|'toggle'} kind
 * @property {number} min
 * @property {number} max
 * @property {number} step
 * @property {number} [defaultValue]
 *
 * @typedef {Object} GainModel
 * @property {boolean} auto                  the device has a hardware AGC ('Auto' in the gain select)
 * @property {{ minDb: number, maxDb: number, stepDb: number }|{ valuesDb: number[] }|null} manual
 *   one composite gain (RTL: 0 … 49.6 dB, nearest supported step); null = no manual gain
 * @property {GainStage[]} stages            the Advanced gain rows; [] = none
 *
 * @typedef {Object} SourceTools
 * @property {{ ratesHz: number[], secondsPerRate: number }} [usbTest]
 * @property {{ bytes: number }} [eeprom]     read-only dump; never a write path
 * @property {true} [tunerFilter]             "Measure tuner filter"
 * @property {true} [calibrate]               PPM calibration against a carrier
 *
 * @typedef {Object} SourceCapabilities
 * @property {string} driverId               'rtlsdr'
 * @property {'webusb'|'webhid+audio'|'websocket'|'file'|'none'} transport
 * @property {string} label                  device name shown in the chip ('Blog V4')
 * @property {string|null} chip              front end shown in Device info ('R828D'); null = unknown
 * @property {boolean} basicMode             open without tuning or gain (unknown tuner)
 * @property {boolean} tunable               false for a file (and for a stick in basic mode)
 * @property {FrequencyRange[]} ranges       what the current HF setting reaches, display Hz, ascending
 * @property {number} maxTuneHz              the clamp the forms use (union of all paths)
 * @property {number[]} sampleRates          offered device rates, ascending
 * @property {number} defaultSampleRate      one of sampleRates (0 when there are none)
 * @property {number|null} unstableAboveHz   the "may drop samples" note; null = none
 * @property {SampleFormat} sampleFormat
 * @property {number} retuneSettleMs         stream to discard after a centre change (scan)
 * @property {boolean} dcSpike               a zero-IF DC spike the remover should treat
 * @property {GainModel} gain
 * @property {{ options: string[], upconverterHz: number|null, unavailable?: string|null }|null} hf
 *   HF path choices for the Source select (null = no HF row); `upconverterHz`:
 *   below it a built-in upconverter carries 'auto' (null = none);
 *   `unavailable` (optional): why the receiver has no HF path yet ('notYet'),
 *   the row then shown aria-disabled with that reason
 * @property {{ forced: null|'hardwired' }|null} biasT   null = no bias-T row
 * @property {boolean} ppm
 * @property {boolean} digitalAgc            the RTL2832U AGC row
 * @property {{ optionsHz: number[] }|null} bandwidth     null = no tuner-bandwidth row; 0 = auto
 * @property {boolean} tcxo
 * @property {SourceTools} tools
 * @property {{ seek: boolean, loop: boolean, speeds: number[] }|null} playback
 *   transport controls of a recorded source (the IQ file); null = a live source
 */

export const SAMPLE_FORMATS = Object.freeze(['cu8', 'cs8', 'cs16', 'cf32']);
export const TRANSPORTS = Object.freeze(['webusb', 'webhid+audio', 'websocket', 'file', 'none']);
export const RANGE_PATHS = Object.freeze(['upconverter', 'directI', 'directQ']);
export const BIAS_T_FORCED = Object.freeze(['hardwired']);
const STAGE_KINDS = ['steps', 'toggle'];

const FIELDS = [
  'driverId', 'transport', 'label', 'chip', 'basicMode', 'tunable', 'ranges', 'maxTuneHz',
  'sampleRates', 'defaultSampleRate', 'unstableAboveHz', 'sampleFormat', 'retuneSettleMs',
  'dcSpike', 'gain', 'hf', 'biasT', 'ppm', 'digitalAgc', 'bandwidth', 'tcxo', 'tools', 'playback',
];
const TOOL_KEYS = ['usbTest', 'eeprom', 'tunerFilter', 'calibrate'];

class CapabilityError extends TypeError {
  constructor(field, reason) {
    super(`SourceCapabilities.${field}: ${reason}`);
    this.name = 'CapabilityError';
    this.field = field;
  }
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isCount = v => Number.isInteger(v) && v >= 0;
const isPositive = v => Number.isFinite(v) && v > 0;
const ascendingUnique = list => list.every((v, i) => i === 0 || v > list[i - 1]);

function need(ok, field, reason) {
  if (!ok) throw new CapabilityError(field, reason);
}

function onlyKeys(obj, allowed, field) {
  for (const key of Object.keys(obj)) need(allowed.includes(key), `${field}.${key}`, 'unknown field');
}

function checkRanges(ranges, maxTuneHz) {
  need(Array.isArray(ranges), 'ranges', 'not an array');
  ranges.forEach((range, i) => {
    const field = `ranges[${i}]`;
    need(isObject(range), field, 'not an object');
    onlyKeys(range, ['fromHz', 'toHz', 'path'], field);
    need(isCount(range.fromHz), `${field}.fromHz`, 'not a whole Hz count');
    need(Number.isInteger(range.toHz) && range.toHz >= range.fromHz, `${field}.toHz`, 'below fromHz');
    need(range.toHz <= maxTuneHz, `${field}.toHz`, 'above maxTuneHz');
    need(range.path === undefined || RANGE_PATHS.includes(range.path), `${field}.path`, 'unknown path');
    need(i === 0 || range.fromHz > ranges[i - 1].fromHz, `${field}.fromHz`, 'ranges not ascending');
  });
}

function checkGain(gain) {
  need(isObject(gain), 'gain', 'not an object');
  onlyKeys(gain, ['auto', 'manual', 'stages'], 'gain');
  need(typeof gain.auto === 'boolean', 'gain.auto', 'not a boolean');
  const { manual } = gain;
  if (manual !== null) {
    need(isObject(manual), 'gain.manual', 'not an object or null');
    if ('valuesDb' in manual) {
      onlyKeys(manual, ['valuesDb'], 'gain.manual');
      need(Array.isArray(manual.valuesDb) && manual.valuesDb.length > 0
        && manual.valuesDb.every(Number.isFinite) && ascendingUnique(manual.valuesDb), 'gain.manual.valuesDb', 'not an ascending list of dB');
    } else {
      onlyKeys(manual, ['minDb', 'maxDb', 'stepDb'], 'gain.manual');
      need(Number.isFinite(manual.minDb), 'gain.manual.minDb', 'not a number');
      need(Number.isFinite(manual.maxDb) && manual.maxDb > manual.minDb, 'gain.manual.maxDb', 'not above minDb');
      need(isPositive(manual.stepDb), 'gain.manual.stepDb', 'not positive');
    }
  }
  need(Array.isArray(gain.stages), 'gain.stages', 'not an array');
  const ids = new Set();
  gain.stages.forEach((stage, i) => {
    const field = `gain.stages[${i}]`;
    need(isObject(stage), field, 'not an object');
    onlyKeys(stage, ['id', 'labelKey', 'kind', 'min', 'max', 'step', 'defaultValue'], field);
    need(typeof stage.id === 'string' && stage.id !== '', `${field}.id`, 'not a name');
    need(!ids.has(stage.id), `${field}.id`, 'duplicate stage');
    ids.add(stage.id);
    need(typeof stage.labelKey === 'string' && stage.labelKey !== '', `${field}.labelKey`, 'not a key');
    need(STAGE_KINDS.includes(stage.kind), `${field}.kind`, 'unknown kind');
    need(Number.isFinite(stage.min), `${field}.min`, 'not a number');
    need(Number.isFinite(stage.max) && stage.max > stage.min, `${field}.max`, 'not above min');
    need(isPositive(stage.step), `${field}.step`, 'not positive');
    need(stage.defaultValue === undefined
      || (Number.isFinite(stage.defaultValue) && stage.defaultValue >= stage.min && stage.defaultValue <= stage.max),
    `${field}.defaultValue`, 'outside min…max');
  });
}

function checkTools(tools) {
  need(isObject(tools), 'tools', 'not an object');
  onlyKeys(tools, TOOL_KEYS, 'tools');
  if (tools.usbTest !== undefined) {
    const { usbTest } = tools;
    need(isObject(usbTest), 'tools.usbTest', 'not an object');
    onlyKeys(usbTest, ['ratesHz', 'secondsPerRate'], 'tools.usbTest');
    need(Array.isArray(usbTest.ratesHz) && usbTest.ratesHz.length > 0 && usbTest.ratesHz.every(isPositive),
      'tools.usbTest.ratesHz', 'not a list of rates');
    need(isPositive(usbTest.secondsPerRate), 'tools.usbTest.secondsPerRate', 'not positive');
  }
  if (tools.eeprom !== undefined) {
    need(isObject(tools.eeprom), 'tools.eeprom', 'not an object');
    onlyKeys(tools.eeprom, ['bytes'], 'tools.eeprom');
    need(Number.isInteger(tools.eeprom.bytes) && tools.eeprom.bytes > 0, 'tools.eeprom.bytes', 'not a byte count');
  }
  for (const flag of ['tunerFilter', 'calibrate']) {
    need(tools[flag] === undefined || tools[flag] === true, `tools.${flag}`, 'present only as true');
  }
}

/**
 * Throws a TypeError naming the first bad field (tests and drivers call it;
 * the service never does at runtime). Unknown fields are errors too, so a
 * typo in a driver's literal cannot hide a row.
 * @param {SourceCapabilities} caps
 * @returns {SourceCapabilities} caps, for chaining
 */
export function validateCapabilities(caps) {
  need(isObject(caps), '(root)', 'not an object');
  for (const field of FIELDS) need(field in caps, field, 'missing');
  onlyKeys(caps, FIELDS, '(root)');
  need(typeof caps.driverId === 'string' && caps.driverId !== '', 'driverId', 'not a name');
  need(TRANSPORTS.includes(caps.transport), 'transport', 'unknown transport');
  need(typeof caps.label === 'string' && caps.label !== '', 'label', 'not a name');
  need(caps.chip === null || (typeof caps.chip === 'string' && caps.chip !== ''), 'chip', 'not a name or null');
  for (const flag of ['basicMode', 'tunable', 'dcSpike', 'ppm', 'digitalAgc', 'tcxo']) {
    need(typeof caps[flag] === 'boolean', flag, 'not a boolean');
  }
  need(isCount(caps.maxTuneHz), 'maxTuneHz', 'not a whole Hz count');
  checkRanges(caps.ranges, caps.maxTuneHz);
  need(Array.isArray(caps.sampleRates) && caps.sampleRates.every(isPositive) && ascendingUnique(caps.sampleRates),
    'sampleRates', 'not an ascending list of rates');
  need(caps.sampleRates.length === 0 ? caps.defaultSampleRate === 0 : caps.sampleRates.includes(caps.defaultSampleRate),
    'defaultSampleRate', 'not one of sampleRates');
  need(caps.unstableAboveHz === null || isPositive(caps.unstableAboveHz), 'unstableAboveHz', 'not a rate or null');
  need(SAMPLE_FORMATS.includes(caps.sampleFormat), 'sampleFormat', 'unknown format');
  need(Number.isFinite(caps.retuneSettleMs) && caps.retuneSettleMs >= 0, 'retuneSettleMs', 'not a duration');
  checkGain(caps.gain);
  if (caps.hf !== null) {
    need(isObject(caps.hf), 'hf', 'not an object or null');
    onlyKeys(caps.hf, ['options', 'upconverterHz', 'unavailable'], 'hf');
    need(caps.hf.unavailable === undefined || caps.hf.unavailable === null
      || (typeof caps.hf.unavailable === 'string' && caps.hf.unavailable !== ''), 'hf.unavailable', 'not a reason or null');
    need(Array.isArray(caps.hf.options) && caps.hf.options.length > 0
      && caps.hf.options.every(o => typeof o === 'string' && o !== '')
      && new Set(caps.hf.options).size === caps.hf.options.length, 'hf.options', 'not a list of path names');
    need(caps.hf.upconverterHz === null || (Number.isInteger(caps.hf.upconverterHz) && caps.hf.upconverterHz > 0),
      'hf.upconverterHz', 'not Hz or null');
  }
  if (caps.biasT !== null) {
    need(isObject(caps.biasT), 'biasT', 'not an object or null');
    onlyKeys(caps.biasT, ['forced'], 'biasT');
    need(caps.biasT.forced === null || BIAS_T_FORCED.includes(caps.biasT.forced), 'biasT.forced', 'unknown');
  }
  if (caps.bandwidth !== null) {
    need(isObject(caps.bandwidth), 'bandwidth', 'not an object or null');
    onlyKeys(caps.bandwidth, ['optionsHz'], 'bandwidth');
    const { optionsHz } = caps.bandwidth;
    need(Array.isArray(optionsHz) && optionsHz.length > 0 && optionsHz.every(isCount) && ascendingUnique(optionsHz),
      'bandwidth.optionsHz', 'not an ascending list of Hz');
  }
  checkTools(caps.tools);
  if (caps.playback !== null) {
    const { playback } = caps;
    need(isObject(playback), 'playback', 'not an object or null');
    onlyKeys(playback, ['seek', 'loop', 'speeds'], 'playback');
    need(typeof playback.seek === 'boolean', 'playback.seek', 'not a boolean');
    need(typeof playback.loop === 'boolean', 'playback.loop', 'not a boolean');
    need(Array.isArray(playback.speeds) && playback.speeds.length > 0 && playback.speeds.every(isPositive)
      && ascendingUnique(playback.speeds), 'playback.speeds', 'not an ascending list of speeds');
  }
  return caps;
}

/**
 * Freezes a descriptor and everything inside it (a driver's literal, a
 * test's). Inside first, then the object itself, and into objects that are
 * already frozen too: a frozen shell may still hold unfrozen inner objects.
 */
export function freezeCapabilities(caps) {
  const seen = new Set();
  const freeze = value => {
    if (value === null || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    for (const inner of Object.values(value)) freeze(inner);
    return Object.isFrozen(value) ? value : Object.freeze(value);
  };
  return freeze(caps);
}

/**
 * The frozen "nothing" descriptor: every row hidden. A file or an unknown
 * source starts from it and spreads in what it has.
 * @type {SourceCapabilities}
 */
export const NO_CAPABILITIES = freezeCapabilities({
  driverId: 'none',
  transport: 'none',
  label: 'No receiver',
  chip: null,
  basicMode: false,
  tunable: false,
  ranges: [],
  maxTuneHz: 0,
  sampleRates: [],
  defaultSampleRate: 0,
  unstableAboveHz: null,
  sampleFormat: 'cf32',
  retuneSettleMs: 0,
  dcSpike: false,
  gain: { auto: false, manual: null, stages: [] },
  hf: null,
  biasT: null,
  ppm: false,
  digitalAgc: false,
  bandwidth: null,
  tcxo: false,
  tools: {},
  playback: null,
});
