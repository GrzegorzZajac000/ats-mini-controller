// Number formatting for the RTL-SDR workspace, matching the design's
// conventions: compact units ("2.4 MS/s", "600 kHz", "293 Hz"), grouped
// frequencies ("145.500.000"), three-decimal MHz labels ("145.500") and
// the U+2212 minus sign ("−63 dBFS") used across the design.
//
// A number with a fractional part is written in the reader's locale:
// a point in English, a comma in Polish, German and
// Italian ("12,5 kHz", "145,500 MHz"; a German reader takes "145.000 MHz"
// for 145 thousand). Every formatter takes the locale as its LAST argument,
// 'en' by default, so a caller that passes none (and the English tests)
// reads exactly as before; components get them bound through
// useSdrFormat() (src/features/sdr/useSdrFormat.js). Never thousands
// grouping ("1766,000 MHz"), and the same digits toFixed gave. Untouched,
// in every locale: the grouped readout digits ("0145.500.000", the radio
// convention), counts, durations, and the parser below, which reads a
// comma and a point alike.

import { VFO_MODE_LABELS } from '../sdr/tuning.js';

const MINUS = '−';

// One Intl.NumberFormat per locale and digit range: building one costs far
// more than formatting, and the spectrum's labels format every frame.
const numberFormats = new Map();

/**
 * `value` with between `minDecimals` and `maxDecimals` fraction digits in
 * `locale`, no grouping, ASCII minus ("-12,3"): the building block for the
 * formatters below and for the components' own units ("12,5k").
 */
export function formatNumber(value, minDecimals = 0, maxDecimals = minDecimals, locale = 'en') {
  const key = `${locale}|${minDecimals}|${maxDecimals}`;
  let format = numberFormats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(locale, {
      minimumFractionDigits: minDecimals,
      maximumFractionDigits: maxDecimals,
      useGrouping: false,
    });
    numberFormats.set(key, format);
  }
  // Rounded by toFixed first: Intl rounds the shortest decimal form (1.005
  // -> "1.01") where toFixed rounds the binary value (1.005 -> "1.00"), and
  // a label must keep the digits it had. Intl then only writes them. Some
  // locales write U+2212 themselves; one minus everywhere, the callers that
  // want U+2212 swap it in.
  return format.format(Number(Number(value).toFixed(maxDecimals))).replace(/^\u2212/, '-');
}

const typographicMinus = text => (text.startsWith('-') ? MINUS + text.slice(1) : text);

// 2400000 -> "2.4 MHz", 600000 -> "600 kHz", 293 -> "293 Hz",
// 1090000000 -> "1.09 GHz" (de "2,4 MHz").
export function formatCompactHz(hz, locale = 'en') {
  const abs = Math.abs(hz);
  if (abs >= 1000000000) return `${formatNumber(hz / 1000000000, 0, 2, locale)} GHz`;
  if (abs >= 1000000) return `${formatNumber(hz / 1000000, 0, 2, locale)} MHz`;
  if (abs >= 1000) return `${formatNumber(hz / 1000, 0, 2, locale)} kHz`;
  return `${Math.round(hz)} Hz`;
}

// 2400000 -> "2.4 MS/s", 300000 -> "300 kS/s".
export function formatRate(hz, locale = 'en') {
  const abs = Math.abs(hz);
  if (abs >= 1000000) return `${formatNumber(hz / 1000000, 0, 2, locale)} MS/s`;
  // One decimal below 100 kS/s, whole kS/s above: "266.67" was noise.
  if (abs >= 1000) return `${formatNumber(hz / 1000, 0, abs >= 100000 ? 0 : 1, locale)} kS/s`;
  return `${Math.round(hz)} S/s`;
}

// A rate stated as exact (DAB+ "Needs exactly 2.048 MS/s"): every
// significant digit, up to 6 decimals, never rounded to 2.
export function formatRateExact(hz, locale = 'en') {
  const abs = Math.abs(hz);
  if (abs >= 1000000) return `${formatNumber(hz / 1000000, 0, 6, locale)} MS/s`;
  if (abs >= 1000) return `${formatNumber(hz / 1000, 0, 3, locale)} kS/s`;
  return `${Math.round(hz)} S/s`;
}

// 145500000 -> "145.500" (fixed decimals, MHz assumed by the label next
// to it; de "145,500").
export function formatFreqMhz(hz, decimals = 3, locale = 'en') {
  return formatNumber(hz / 1000000, decimals, decimals, locale);
}

// 145500000 -> "145.500", 446006250 -> "446.00625": three decimals, more
// only where the frequency has them (to the Hz), so an off-raster channel
// is never shown rounded onto its neighbour.
export function formatFreqMhzExact(hz, locale = 'en') {
  return formatNumber(hz / 1000000, 3, 6, locale);
}

// 145500000 -> "145.500.000" (the radio's digit groups, in every locale).
export function formatFreqGrouped(hz) {
  const rounded = Math.max(0, Math.round(hz));
  // Grouped from the Hz end, the MHz part whole (the readout's MMMM.kkk.hhh):
  // 1090.6 MHz is "1090.600.000", never "109.060.000.0".
  const digits = String(rounded).padStart(9, '0');
  return `${digits.slice(0, -6)}.${digits.slice(-6, -3)}.${digits.slice(-3)}`;
}

// -63 -> "−63" (U+2212, as drawn).
export function formatSigned(value, decimals = 0, locale = 'en') {
  return typographicMinus(formatNumber(value, decimals, decimals, locale));
}

// -63 -> "−63 dBFS".
export function formatDbfs(value, decimals = 0, locale = 'en') {
  return `${formatSigned(value, decimals, locale)} dBFS`;
}

// 0.5 -> "+0.5".
export function formatPlus(value, decimals = 1, locale = 'en') {
  const rounded = formatNumber(value, decimals, decimals, locale);
  if (rounded.startsWith('-')) return MINUS + rounded.slice(1);
  return `+${rounded}`;
}

// 38400 -> "38 400" (plain space grouping in every locale, as drawn).
export function formatCount(value) {
  return String(Math.max(0, Math.round(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

// 1.2 -> "1.2 %".
export function formatPct(value, decimals = 1, locale = 'en') {
  return `${formatNumber(value, decimals, decimals, locale)} %`;
}

// 133 -> "02:13", 3661 -> "1:01:01" (hours only past the hour).
export function formatDuration(totalSeconds) {
  const clamped = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const hours = Math.floor(clamped / 3600);
  const minutes = Math.floor((clamped % 3600) / 60);
  const seconds = clamped % 60;
  const mmss = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return hours > 0 ? `${hours}:${mmss}` : mmss;
}

// 6600000 -> "6.6 MB", 288000000 -> "288 MB" (SI units: the 288 MB
// under the design's one-minute 2.4 MS/s IQ capture is 2.4e6 × 2 × 60).
export function formatBytes(totalBytes, locale = 'en') {
  const clamped = Math.max(0, Math.round(Number(totalBytes) || 0));
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = clamped;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  const num = unit === 0 ? String(value) : value >= 100 ? String(Math.round(value)) : formatNumber(value, 1, 1, locale);
  return `${num} ${units[unit]}`;
}

// Every formatter above bound to one locale, cached so the same locale
// always hands back the same object (a memo comparator or a dependency
// list sees no change on a re-render). useSdrFormat() returns this for the
// page's locale; code outside React passes its own.
const formatters = new Map();
export function sdrFormatter(locale = 'en') {
  let bound = formatters.get(locale);
  if (!bound) {
    bound = Object.freeze({
      locale,
      number: (value, minDecimals = 0, maxDecimals = minDecimals) => formatNumber(value, minDecimals, maxDecimals, locale),
      compactHz: hz => formatCompactHz(hz, locale),
      rate: hz => formatRate(hz, locale),
      rateExact: hz => formatRateExact(hz, locale),
      freqMhz: (hz, decimals = 3) => formatFreqMhz(hz, decimals, locale),
      freqMhzExact: hz => formatFreqMhzExact(hz, locale),
      grouped: formatFreqGrouped,
      signed: (value, decimals = 0) => formatSigned(value, decimals, locale),
      dbfs: (value, decimals = 0) => formatDbfs(value, decimals, locale),
      plus: (value, decimals = 1) => formatPlus(value, decimals, locale),
      pct: (value, decimals = 1) => formatPct(value, decimals, locale),
      bytes: totalBytes => formatBytes(totalBytes, locale),
      count: formatCount,
      duration: formatDuration,
    });
    formatters.set(locale, bound);
  }
  return bound;
}

const NUMBER = '\\d+(?:[.,]\\d+)?|[.,]\\d+';
const ENTRY_RE = new RegExp(`^(${NUMBER})([kmg])?(?:/(${NUMBER})(hz|k|m)?)?$`);
const toNumber = text => Number.parseFloat(text.replace(',', '.'));

// The frequency field's typed entry: "145.5M", "7074k", "1.09G", bare
// digits are MHz (ham shorthand; a lower-case m is MHz as well, never
// milli), optionally "/width" ("162.4/12.5k", a bare width is kHz).
// Anything outside 0 Hz to `maxHz` (the source's top, capabilities.maxTuneHz;
// 2 GHz when a caller passes none) or a 50 Hz-500 kHz width is refused
// (null) rather than clamped: a silently different frequency is worse than
// a hint.
export function parseFrequencyEntry(text, { maxHz = 2e9 } = {}) {
  const match = ENTRY_RE.exec(String(text).replace(/\s+/g, '').toLowerCase());
  if (!match) return null;
  const [, freqText, freqUnit, widthText, widthUnit] = match;
  const freqHz = Math.round(toNumber(freqText) * ({ k: 1e3, g: 1e9 }[freqUnit] ?? 1e6));
  if (!Number.isFinite(freqHz) || freqHz < 0 || freqHz > maxHz) return null;
  if (widthText === undefined) return { freqHz, bandwidthHz: null };
  const bandwidthHz = Math.round(toNumber(widthText) * ({ hz: 1, m: 1e6 }[widthUnit] ?? 1e3));
  if (!Number.isFinite(bandwidthHz) || bandwidthHz < 50 || bandwidthHz > 5e5) return null;
  return { freqHz, bandwidthHz };
}

// The mode words a search may end in: every mode's label ("NFM", "CW-R")
// and its key ("cwr"), case-insensitive. "fm" is picked by the frequency
// (parseSdrQuery).
const MODE_BY_WORD = new Map(Object.entries(VFO_MODE_LABELS).flatMap(([mode, label]) => [
  [label.toLowerCase(), mode],
  [mode, mode],
]));
// "fm" from here up is broadcast FM (the 76-108 MHz bands), below it NFM.
const BROADCAST_FM_FROM_HZ = 76_000_000;
// A bare number above this is kHz ("9580" is 9.58 MHz, as the ATS palette
// reads it). Syntax, not a cap: it stays 2000 whatever the source's
// top, so "2400" is 2.4 MHz even on a 6 GHz source ("2400 MHz" is not).
const BARE_KHZ_ABOVE = 2000;
const BARE_NUMBER = /^\d+(?:[.,]\d+)?$/;
// One digit, with at most a unit letter ("5", "2m"): a word fragment or a
// band name in a search, not a frequency anyone types there.
const ONE_DIGIT = /^\d[kmg]?(?:\/|$)/;

/**
 * A ⌘K query in the RTL-SDR syntax: the frequency field's typed entry
 * (parseFrequencyEntry: "145.5" is MHz, "7074k", "162.4/12.5k") with the
 * unit words people type ("145.5 MHz", "9,58 MHz", "1.09 GHz", "/12.5 kHz")
 * and one optional mode word at the end ("145.5 MHz nfm", "7074k usb";
 * "fm" is WFM from 76 MHz, NFM below). A bare number above 2000 is kHz
 * ("9580"). Returns { freqHz, bandwidthHz, mode } (null where not given) or
 * null for anything else: a name, a second mode word, one digit ("2m" is
 * the band), under 1 kHz, above `maxHz` (the source's top; 2 GHz by default).
 */
export function parseSdrQuery(text, { maxHz } = {}) {
  let query = String(text ?? '').trim().toLowerCase();
  let mode = null;
  const last = /\s+(\S+)$/.exec(query);
  if (last && (MODE_BY_WORD.has(last[1]) || last[1] === 'fm')) {
    mode = last[1];
    query = query.slice(0, last.index);
  }
  // "MHz" → "m" and so on; a width's bare "Hz" stays (the entry knows it).
  query = query.replace(/\s*([kmg])hz\b/g, '$1').replace(/\s+/g, '');
  if (ONE_DIGIT.test(query)) return null;
  const [freqText, ...width] = query.split('/');
  if (BARE_NUMBER.test(freqText) && Number.parseFloat(freqText.replace(',', '.')) > BARE_KHZ_ABOVE) {
    query = [`${freqText}k`, ...width].join('/');
  }
  const entry = parseFrequencyEntry(query, { maxHz });
  if (!entry || entry.freqHz < 1000) return null;
  if (mode === 'fm') mode = entry.freqHz >= BROADCAST_FM_FROM_HZ ? 'wfm' : 'nfm';
  else if (mode) mode = MODE_BY_WORD.get(mode);
  return { ...entry, mode };
}
