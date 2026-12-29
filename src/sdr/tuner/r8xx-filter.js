// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// Pure helpers (no I/O): the filter register fields, the IF-centre rule,
// the choice of a measured configuration for a requested width or for
// Auto, the measurement's prediction step and the stored table's sanitiser
// and acceptance rules. The datasheets give the fields and their order
// (widest to narrowest) but no Hz values, so every width here comes from
// the stick's own measurement (src/sdr/device/filter-measurement.js).
//
// Relative imports with an explicit `.js` extension (src/sdr/errors.js).

import { MAX_SAMPLE_RATE_HIGH } from '../usb/constants.js';

// R10[3:0] FILT_CODE, "filter bandwidth manual fine tune": 0000 widest …
// 1111 narrowest (R820T2 Register Description, Table 1-3, p. 7).
export const REG_FILT = 0x0a;
export const MASK_FILT_CODE = 0x0f;
// R11[6:5] FILT_BW, the coarse tune (00 widest, 01/10 middle, 11 narrowest),
// and R11[3:0] HPF, the high-pass corner (0000 highest … 1111 lowest), in one
// write (RD p. 8). The mask leaves R11[7] and R11[4] alone: bit 4 starts a
// filter calibration.
export const REG_FILT_BW_HPF = 0x0b;
export const MASK_FILT_BW_HPF = 0x6f;
export const SHIFT_FILT_BW = 5;
// R30[6] FILTER_EXT, "filter extension under weak signal" (RD Table 1-3,
// p. 11; the matrix on p. 5 draws the same bit as a fixed 1).
export const REG_FILTER_EXT = 0x1e;
export const MASK_FILTER_EXT = 0x40;

// What open() leaves programmed (the init table plus initElectronics): the
// coarse field narrowest, HPF 1011, FILTER_EXT on, IF 3.57 MHz. The default
// FILT_CODE is the session's calibration result, never a constant.
export const DEFAULT_FILT_BW = 0b11;
export const DEFAULT_HPF = 0b1011;
export const DEFAULT_FILTER_EXT = 1;
export const DEFAULT_IF_HZ = 3_570_000;

// The PLL's mixer divider bottoms out at /2 for LOs up to 1770 MHz
// (r8xx-base.js refuses a higher LO).
export const LO_MAX_HZ = 1_770_000_000;
// A configuration narrower than this is not worth keeping.
export const MIN_WIDTH_HZ = 200_000;
// The ADC samples the IF at 28.8 MHz: nothing above 14.4 MHz is an IF.
export const MAX_IF_EDGE_HZ = 14_400_000;

export const FILTER_TABLE_VERSION = 1;
export const FILTER_ALGO_VERSION = 1;

// --- Tunables (spec section 8) ------------------------------------------------
// Fold guard and minimum IF: the demod IF sits at least half the sample
// rate plus the decimation filter's transition band above analog DC, and
// never closer than 1 MHz to the mixer's DC offset and LO feedthrough.
export const IF_GUARD_MIN_HZ = 100_000;
export const GUARD_FRACTION = 0.25;
export const MIN_IF_HZ = 1_000_000;
// Auto with a table: narrow only to a configuration whose -1 dB edges
// cover the capture plus 5 % of the rate on each side. Off: on
// a real R820T the passband carries ±1.5 dB of ripple and tilt over
// 1-7 MHz, so the -1 dB edges collapse (one configuration measured 0.56-6.47
// MHz at -3 dB came out 3.04-3.70 MHz at -1 dB) and Auto would never find a
// fit; Auto keeps the filter open() programs at every rate. The code path
// stays, for a better -1 dB estimate.
export const AUTO_NARROWING = false;
export const AUTO_EDGE_MARGIN = 0.05;
// The prediction asks for 1.5 × the rate for Auto's targets: the families
// give only -3 dB edges, and Auto needs the -1 dB passband to cover 1.1 ×.
export const AUTO_PREDICT_FACTOR = 1.5;
// A calibration code within 1 of the measured one is session noise.
export const CAL_ACCEPT_DELTA = 1;
// Verifications per run (the run time: 24 took 118 s of a 346 s run
// on a real R820T, 31.5 ms a step).
export const MAX_VERIFICATIONS = 24;

// The measured width a request needs: the edge estimator
// overstates a width under noise (with 0.2 dB of step noise both edges move
// outward, the high one by 6-20 kHz on average and up to ~70 kHz at the
// 95th percentile), so a configuration serves W only when it measured at
// least W + max(30 kHz, 1.5 % of W). The same allowance pads Auto's
// coverage test.
export const WIDTH_ALLOWANCE_MIN_HZ = 30_000;
export const WIDTH_ALLOWANCE_FRACTION = 0.015;
// A manual option is offered when the configuration that serves it is at
// most this much wider than asked (the spec's "≈" label threshold, 7.9):
// a 1 MHz request served by a 1.24 MHz passband is not a 1 MHz filter.
export const OFFER_SLACK_MIN_HZ = 100_000;
export const OFFER_SLACK_FRACTION = 0.1;

/** The width a measured configuration must exceed a request by. */
export function widthAllowance(widthHz) {
  return Math.max(WIDTH_ALLOWANCE_MIN_HZ, WIDTH_ALLOWANCE_FRACTION * widthHz);
}

const TUNERS = ['R820T', 'R828D'];
const MAX_CONFIGS = 64;
const MAX_WARNINGS = 20;

const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const finiteOr = (v, fallback) => (Number.isFinite(v) ? v : fallback);
const codesKey = c => `${c.filtBw}:${c.filtCode}:${c.hpf}`;

/** The -3 dB width of a measured configuration (derived, never stored). */
export function widthOf(config) {
  return config.highHz - config.lowHz;
}

/** The centre of a measured configuration's -3 dB passband. */
export function centreOf(config) {
  return (config.lowHz + config.highHz) / 2;
}

/** The codes open() programs, with this session's calibration result. */
export function defaultCodes(calCode) {
  return { filtBw: DEFAULT_FILT_BW, filtCode: calCode, hpf: DEFAULT_HPF, filterExt: DEFAULT_FILTER_EXT };
}

/** True for a codes object every field of which is in range. */
export function validCodes(codes) {
  if (!codes || typeof codes !== 'object') return false;
  const ext = codes.filterExt === true ? 1 : codes.filterExt === false ? 0 : codes.filterExt;
  return isInt(codes.filtBw, 0, 3) && isInt(codes.filtCode, 0, 15) && isInt(codes.hpf, 0, 15) && (ext === 0 || ext === 1);
}

/** The fold guard above fs/2: at least 100 kHz, else a quarter of the rate. */
export function guard(sampleRate) {
  const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0;
  return Math.max(IF_GUARD_MIN_HZ, GUARD_FRACTION * fs);
}

/**
 * The tuner IF for a passband [lowHz, highHz]: its centre, raised to clear
 * the fold guard and the minimum IF, rounded to 1 kHz, then capped (rounded
 * down) so the LO stays at or below LO_MAX_HZ for the PLL frequency being
 * tuned. pllHz 0 = no ceiling (the centre is not known yet).
 */
export function ifCentre(lowHz, highHz, sampleRate, pllHz = 0) {
  const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0;
  let f = Math.max((lowHz + highHz) / 2, fs / 2 + guard(fs), MIN_IF_HZ);
  f = Math.round(f / 1000) * 1000;
  let loLimited = false;
  if (Number.isFinite(pllHz) && pllHz > 0) {
    const ceiling = Math.floor((LO_MAX_HZ - pllHz) / 1000) * 1000;
    if (f > ceiling) {
      f = ceiling;
      loLimited = true;
    }
  }
  return { ifHz: f, loLimited };
}

/** True when a width W centred on the IF sits inside [lowHz, highHz] (1 kHz tolerance). */
export function fits(lowHz, highHz, widthHz, ifHz) {
  return ifHz - widthHz / 2 >= lowHz - 1000 && ifHz + widthHz / 2 <= highHz + 1000;
}

/**
 * The prediction's cost of a configuration for a target width (lower is
 * better): the excess width in MHz, a penalty for a centre too low to serve
 * the highest sample rate, and small preferences for the calibrated
 * FILT_CODE, the default HPF and 01 over 10 for the middle coarse step.
 */
export function configCost(config, targetHz, { calCode = null, maxRate = MAX_SAMPLE_RATE_HIGH } = {}) {
  const width = widthOf(config);
  const centreForAllRates = maxRate / 2 + guard(maxRate);
  return (width - targetHz) / 1e6
    + (centreOf(config) < centreForAllRates ? 1 : 0)
    + (config.filtCode !== calCode ? 0.05 : 0)
    + (config.hpf !== DEFAULT_HPF ? 0.02 : 0)
    + (config.filtBw === 0b10 ? 0.01 : 0);
}

function narrowestByCost(list, targetHz, calCode) {
  return list.reduce((best, item) => {
    if (!best) return item;
    const wa = widthOf(item.config);
    const wb = widthOf(best.config);
    if (wa !== wb) return wa < wb ? item : best;
    return configCost(item.config, targetHz, { calCode }) < configCost(best.config, targetHz, { calCode }) ? item : best;
  }, null);
}

/**
 * Manual width W: the narrowest configuration whose -3 dB
 * passband is at least W (plus the allowance, widthAllowance) and fits
 * around its IF at this rate; else the
 * widest one whose passband holds the IF ('clamped'); else null (the caller
 * applies the default filter, 'no-fit'). Near the top of the tuning range
 * the LO ceiling may lower the IF: a configuration that fits only without
 * the ceiling is applied anyway, with the warning 'lo-limit'.
 */
export function chooseConfig(table, widthHz, { sampleRate = 0, pllHz = 0 } = {}) {
  const configs = table?.configs ?? [];
  if (configs.length === 0) return null;
  const calCode = table.calCode ?? null;
  const placed = pll => configs.map(config => {
    const { ifHz, loLimited } = ifCentre(config.lowHz, config.highHz, sampleRate, pll);
    return { config, ifHz, loLimited };
  });
  // At least W plus the allowance, and that much room around the IF.
  const need = widthHz + widthAllowance(widthHz);
  const usable = list => list.filter(({ config, ifHz }) => widthOf(config) >= need && fits(config.lowHz, config.highHz, need, ifHz));

  const capped = placed(pllHz);
  const best = narrowestByCost(usable(capped), widthHz, calCode);
  if (best) return { ...best, reason: null, warnings: [] };

  if (pllHz > 0) {
    // Fits only with the IF at its nominal centre: the ceiling moved it.
    const nominal = narrowestByCost(usable(placed(0)), widthHz, calCode);
    if (nominal) {
      const at = capped.find(item => item.config === nominal.config);
      return { ...at, reason: null, warnings: ['lo-limit'] };
    }
  }

  const holding = capped.filter(({ config, ifHz }) => fits(config.lowHz, config.highHz, 0, ifHz));
  if (holding.length === 0) return null;
  const widest = holding.reduce((a, b) => (widthOf(b.config) > widthOf(a.config) ? b : a));
  return { ...widest, reason: 'clamped', warnings: [] };
}

/**
 * Auto with a table: the narrowest configuration whose -1 dB
 * passband covers the whole capture plus the margin on both sides, at the
 * IF the rule gives it. Null when none does, when the rate is unknown or
 * when narrowing is off (the caller applies the default filter).
 */
export function chooseAuto(table, { sampleRate = 0, pllHz = 0, narrowing = AUTO_NARROWING } = {}) {
  if (!narrowing) return null;
  const fs = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 0;
  if (fs === 0) return null;
  // The margin per side, plus half the width allowance of the covered span.
  const margin = AUTO_EDGE_MARGIN * fs + widthAllowance(fs * (1 + 2 * AUTO_EDGE_MARGIN)) / 2;
  let best = null;
  for (const config of table?.configs ?? []) {
    if (!Number.isFinite(config.low1Hz) || !Number.isFinite(config.high1Hz)) continue;
    const { ifHz, loLimited } = ifCentre(config.lowHz, config.highHz, fs, pllHz);
    if (ifHz - fs / 2 - margin < config.low1Hz || ifHz + fs / 2 + margin > config.high1Hz) continue;
    if (!best || widthOf(config) < widthOf(best.config)) best = { config, ifHz, loLimited };
  }
  return best;
}

/**
 * The widths a run must cover: every manual option, and
 * for each sample rate what Auto would ask of the families.
 */
export function measurementTargets(optionsHz, sampleRates, factor = AUTO_PREDICT_FACTOR) {
  const out = new Set();
  for (const hz of optionsHz ?? []) if (Number.isFinite(hz) && hz > 0) out.add(hz);
  for (const rate of sampleRates ?? []) if (Number.isFinite(rate) && rate > 0) out.add(Math.ceil(rate * factor));
  return [...out].sort((a, b) => a - b);
}

/**
 * The prediction step: every pair of a good low-pass
 * entry and a good high-pass entry is a candidate with the edges its two
 * families measured. Per target, the candidates at least that wide in cost
 * order; the picks are each target's cheapest plus the widest candidate,
 * distinct, at most maxVerifications (the smallest targets' picks first,
 * the widest always kept).
 */
export function predictConfigs(lpf, hpf, targetsHz, { calCode = null, maxRate = MAX_SAMPLE_RATE_HIGH, maxVerifications = MAX_VERIFICATIONS } = {}) {
  const candidates = [];
  for (const l of lpf ?? []) {
    if (!l?.ok) continue;
    for (const h of hpf ?? []) {
      if (!h?.ok) continue;
      const config = { filtBw: l.filtBw, filtCode: l.filtCode, hpf: h.hpf, lowHz: h.lowHz, highHz: l.highHz };
      if (widthOf(config) < MIN_WIDTH_HZ) continue;
      candidates.push(config);
    }
  }
  const targets = [...new Set(targetsHz ?? [])].filter(w => Number.isFinite(w) && w > 0).sort((a, b) => a - b);
  const byTarget = targets.map(targetHz => ({
    targetHz,
    // Padded like chooseConfig: a candidate predicted just at W would not
    // serve W once measured.
    candidates: candidates
      .filter(c => widthOf(c) >= targetHz + widthAllowance(targetHz))
      .map(c => ({ ...c, cost: configCost(c, targetHz, { calCode, maxRate }) }))
      .sort((a, b) => a.cost - b.cost),
  }));
  const widest = candidates.reduce((a, b) => (!a || widthOf(b) > widthOf(a) ? b : a), null);
  const picks = [];
  const seen = new Set();
  const take = c => {
    const key = codesKey(c);
    if (seen.has(key)) return;
    seen.add(key);
    picks.push({ filtBw: c.filtBw, filtCode: c.filtCode, hpf: c.hpf, lowHz: c.lowHz, highHz: c.highHz });
  };
  if (widest) take(widest);
  for (const { candidates: list } of byTarget) {
    if (picks.length >= maxVerifications) break;
    if (list.length > 0) take(list[0]);
  }
  // The widest first in the list only to survive the cap; verify in width order.
  picks.sort((a, b) => widthOf(a) - widthOf(b));
  return { picks, byTarget, candidates };
}

function sanitizeEdges(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { lowHz, highHz } = raw;
  if (!Number.isFinite(lowHz) || !Number.isFinite(highHz)) return null;
  if (lowHz < 0 || highHz > MAX_IF_EDGE_HZ || lowHz >= highHz) return null;
  return { lowHz, highHz, lowOpen: raw.lowOpen === true, highOpen: raw.highOpen === true };
}

function sanitizeConfig(raw) {
  if (!raw || typeof raw !== 'object') return null;
  if (!isInt(raw.filtBw, 0, 3) || !isInt(raw.filtCode, 0, 15) || !isInt(raw.hpf, 0, 15)) return null;
  const edges = sanitizeEdges(raw);
  if (!edges || edges.highHz - edges.lowHz < MIN_WIDTH_HZ) return null;
  const { low1Hz, high1Hz } = raw;
  const inner = Number.isFinite(low1Hz) && Number.isFinite(high1Hz)
    && edges.lowHz <= low1Hz && low1Hz < high1Hz && high1Hz <= edges.highHz;
  return {
    filtBw: raw.filtBw,
    filtCode: raw.filtCode,
    hpf: raw.hpf,
    lowHz: edges.lowHz,
    highHz: edges.highHz,
    low1Hz: inner ? low1Hz : null,
    high1Hz: inner ? high1Hz : null,
    lowOpen: edges.lowOpen,
    highOpen: edges.highOpen,
    plateauDb: finiteOr(raw.plateauDb, null),
    rangeDb: finiteOr(raw.rangeDb, null),
  };
}

/**
 * A clean copy of a stored table of this schema and method (v and algo
 * equal to the current constants), or null when it is damaged or holds no
 * valid configuration. Configurations sort by width; widths and centres
 * are derived where needed, never read from storage.
 */
export function sanitizeFilterTable(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.v !== FILTER_TABLE_VERSION || raw.algo !== FILTER_ALGO_VERSION) return null;
  if (!TUNERS.includes(raw.tuner)) return null;
  if (!isInt(raw.calCode, 0, 15)) return null;
  if (typeof raw.measuredAt !== 'string') return null;
  const hash = raw.fingerprint?.eepromHash ?? null;
  if (hash !== null && !(typeof hash === 'string' && /^[0-9a-f]{16}$/.test(hash))) return null;
  const configs = [];
  const seen = new Set();
  for (const item of Array.isArray(raw.configs) ? raw.configs : []) {
    const config = sanitizeConfig(item);
    if (!config) continue;
    const key = codesKey(config);
    if (seen.has(key)) continue;
    seen.add(key);
    configs.push(config);
    if (configs.length >= MAX_CONFIGS) break;
  }
  if (configs.length === 0) return null;
  configs.sort((a, b) => widthOf(a) - widthOf(b));
  const gains = raw.gains && isInt(raw.gains.lna, 0, 15) && isInt(raw.gains.mixer, 0, 15) && isInt(raw.gains.vga, 0, 15)
    ? { lna: raw.gains.lna, mixer: raw.gains.mixer, vga: raw.gains.vga }
    : null;
  return {
    v: FILTER_TABLE_VERSION,
    algo: FILTER_ALGO_VERSION,
    tuner: raw.tuner,
    measuredAt: raw.measuredAt,
    calCode: raw.calCode,
    fingerprint: { eepromHash: hash },
    sampleRate: Number.isFinite(raw.sampleRate) && raw.sampleRate > 0 ? raw.sampleRate : null,
    loHz: Number.isFinite(raw.loHz) && raw.loHz > 0 ? raw.loHz : null,
    gains,
    floorDb: finiteOr(raw.floorDb, null),
    openDefault: sanitizeEdges(raw.openDefault),
    openDefaultNoExt: sanitizeEdges(raw.openDefaultNoExt),
    configs,
    warnings: Array.isArray(raw.warnings)
      ? raw.warnings.filter(w => typeof w === 'string').slice(0, MAX_WARNINGS)
      : [],
  };
}

/**
 * Whether a stored table holds for this stick and session, in
 * this order: none, a schema or method version this app does not know
 * (read on the raw object, before sanitising), damaged, another tuner,
 * another EEPROM (when both hashes are known), a calibration code more
 * than CAL_ACCEPT_DELTA away.
 */
export function acceptFilterTable(table, { tuner = null, calCode = null, eepromHash = null } = {}) {
  if (table === null || table === undefined) return { accepted: false, reason: 'none' };
  if (typeof table !== 'object' || table.v !== FILTER_TABLE_VERSION || table.algo !== FILTER_ALGO_VERSION) {
    return { accepted: false, reason: 'version' };
  }
  const clean = sanitizeFilterTable(table);
  if (!clean) return { accepted: false, reason: 'invalid' };
  if (clean.tuner !== tuner) return { accepted: false, reason: 'tuner' };
  const stored = clean.fingerprint.eepromHash;
  if (stored !== null && eepromHash !== null && eepromHash !== undefined && stored !== eepromHash) {
    return { accepted: false, reason: 'fingerprint' };
  }
  if (!Number.isInteger(calCode) || Math.abs(clean.calCode - calCode) > CAL_ACCEPT_DELTA) {
    return { accepted: false, reason: 'calibration' };
  }
  return { accepted: true, reason: null };
}

/**
 * The Source panel's options: Auto always enabled
 * (and, with narrowing off, always the default filter); a manual width
 * offered only when the accepted table has a configuration that serves it
 * at this rate (chooseConfig, with the allowance) and is at most
 * max(100 kHz, 10 %) wider than asked. Each manual option carries why it
 * is not offered: 'measure' (no accepted table), 'stick' (no measured
 * configuration of that width at all) or 'rate' (one exists but does not
 * fit around its IF at this rate). The selected option is always enabled,
 * so a choice that stops fitting stays selected and comes back where it
 * fits. effectiveWidthHz is the measured width the option gives here
 * (also for the selected one when it is clamped).
 */
export function describeBandwidthOptions(table, { accepted = false, sampleRate = 0, selectedHz = 0, optionsHz = [] } = {}) {
  const usable = accepted && table && Array.isArray(table.configs) && table.configs.length > 0;
  return optionsHz.map(hz => {
    if (hz === 0) {
      const auto = usable ? chooseAuto(table, { sampleRate }) : null;
      return { hz, enabled: true, effectiveWidthHz: auto ? widthOf(auto.config) : null, reason: null };
    }
    if (!usable) return { hz, enabled: hz === selectedHz, effectiveWidthHz: null, reason: 'measure' };
    const slack = Math.max(OFFER_SLACK_MIN_HZ, OFFER_SLACK_FRACTION * hz);
    const need = hz + widthAllowance(hz);
    const near = c => widthOf(c) >= need && widthOf(c) <= hz + slack;
    const pick = chooseConfig(table, hz, { sampleRate });
    const offered = Boolean(pick) && pick.reason === null && near(pick.config);
    const reason = offered ? null : table.configs.some(near) ? 'rate' : 'stick';
    return {
      hz,
      enabled: offered || hz === selectedHz,
      effectiveWidthHz: pick ? widthOf(pick.config) : null,
      reason,
    };
  });
}
