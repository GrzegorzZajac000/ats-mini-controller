// App code (not a port).
// How the decoder views write a value: numbers in the
// page's language through `fmt` (useSdrFormat), times as UTC clock times.
// The exports keep machine formats (src/sdr/decoders/exports.js).

const regionNames = new Map();
/** "PL" → "Poland" / "Polska"…; the code when the browser has no name for it. */
function regionName(code, locale) {
  let names = regionNames.get(locale);
  if (names === undefined) {
    try {
      names = new Intl.DisplayNames([locale], { type: 'region' });
    } catch {
      names = null;
    }
    regionNames.set(locale, names);
  }
  try {
    return names?.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** 12:10:42 (UTC, 24 h) for a wall time in ms. */
export const utcClock = atMs => new Date(atMs).toISOString().slice(11, 19);

/**
 * One table cell as text. `t` is the SdrDecoderViews translator.
 * kinds: text | hz | int | num | time | km | deg (the frozen column kinds),
 * plus audioHz (an audio frequency, a whole number + " Hz") and
 * country (an ISO 3166 alpha-2 code shown as the region's name in the
 * page's language through Intl.DisplayNames; the code itself when unknown).
 * `decimals`: a column's fixed decimal places for `deg` (the meteor pass angles).
 */
export function formatCell(kind, value, fmt, t, decimals) {
  if (value === null || value === undefined || value === '') return t('none');
  if (kind === 'country') return regionName(String(value), fmt.locale ?? 'en');
  if (kind === 'text' || typeof value !== 'number') return String(value);
  if (!Number.isFinite(value)) return t('none');
  switch (kind) {
    case 'hz': return t('units.mhz', { value: fmt.freqMhzExact(value) });
    case 'audioHz': return t('units.hz', { value: fmt.number(Math.round(value), 0) });
    case 'int': return fmt.number(Math.round(value), 0);
    case 'num': return fmt.number(value, 0, 2);
    case 'time': return utcClock(value);
    case 'km': return t('units.km', { value: fmt.number(value, 0, 2) });
    case 'deg': return t('units.deg', { value: fmt.number(value, decimals ?? 0, decimals ?? 1) });
    default: return String(value);
  }
}

/** The sort order of two raw cell values: numbers by value, text by locale, empty last. */
export function compareCells(a, b, locale) {
  const emptyA = a === null || a === undefined || a === '';
  const emptyB = b === null || b === undefined || b === '';
  if (emptyA || emptyB) return emptyA === emptyB ? 0 : emptyA ? 1 : -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), locale, { numeric: true, sensitivity: 'base' });
}

/** A key starting "SdrDecoder" + an upper-case letter is a root key (a decoder's own namespace). */
export const isRootLabel = key => /^SdrDecoder[A-Z]/.test(String(key ?? ''));

/**
 * A label for `labelKey`: `SdrDecoderAis.columns.mmsi` from the
 * messages' root (`tRoot`), anything else under SdrDecoderViews (`tViews`),
 * with `prefix` ("columns." for a table column) put in front.
 */
export const labelOf = (labelKey, tRoot, tViews, prefix = '') => (isRootLabel(labelKey) ? tRoot(labelKey) : tViews(`${prefix}${labelKey}`));

/**
 * A table cell's text: a column with `valuesKey`
 * shows a string value as the root message `${valuesKey}.${value}` when it
 * exists (an AIS ship type), else as its kind says. Sorting and the CSV keep
 * the raw value.
 */
export function cellText(col, value, fmt, t, tRoot) {
  if (col.valuesKey && typeof value === 'string' && value !== '' && tRoot?.has?.(`${col.valuesKey}.${value}`)) {
    return tRoot(`${col.valuesKey}.${value}`);
  }
  return formatCell(col.kind, value, fmt, t, col.decimals);
}

/**
 * A message row's visible parts: `text`, the message itself (a
 * row's `labelKey`, a root key such as SdrDecoderAdsb.alerts.sq7700, wins
 * over its English `text` when the messages have it), and `meta`, short
 * marks drawn before it from the fields the decoders emit: an ADS-B
 * alert's aircraft, POCSAG's RIC, function, kind and a cut-off message,
 * ACARS's failed block check and an incomplete message. RICs go in as
 * strings, so they are never grouped like a count.
 */
// A DSC call's nature of distress (ITU-R M.493-15 Table A1-3,
// the `SdrDecoderDsc.natures` keys) and its position in degrees and whole
// minutes, as the decoder's table writes them (no decimal sign to localise).
const DSC_NATURES = Object.freeze({
  100: 'fire', 101: 'flooding', 102: 'collision', 103: 'grounding', 104: 'listing', 105: 'sinking',
  106: 'adrift', 107: 'undesignated', 108: 'abandoning', 109: 'piracy', 110: 'mob', 112: 'epirb',
});
function dscDm(v, w, pos, neg) {
  const a = Math.abs(v);
  let d = Math.floor(a);
  let m = Math.round((a - d) * 60);
  if (m === 60) {
    d += 1;
    m = 0;
  }
  return `${String(d).padStart(w, '0')}°${String(m).padStart(2, '0')}′${v < 0 ? neg : pos}`;
}

export function messageParts(row, tRoot) {
  const has = key => typeof key === 'string' && !!tRoot?.has?.(key);
  const meta = [];
  let text = row.text ?? '';
  if (has(row.labelKey)) {
    text = tRoot(row.labelKey);
    const who = [row.icao, row.call].filter(v => typeof v === 'string' && v !== '').join(' ');
    if (who) meta.push(who);
  }
  // DMR, dPMR and D-STAR rows carry their text as `labels`,
  // [key, params] pairs under SdrDecoder*.rows; `text` is the English twin,
  // kept when any key is missing.
  if (Array.isArray(row.labels) && row.labels.length > 0 && row.labels.every(l => has(l?.[0]))) {
    text = row.labels.map(([k, p]) => tRoot(k, p)).join(' · ');
  }
  if (Number.isFinite(row.ric)) {
    if (has('SdrDecoderPocsag.ric')) meta.push(tRoot('SdrDecoderPocsag.ric', { ric: String(row.ric) }));
    if (typeof row.func === 'string' && has('SdrDecoderPocsag.func')) meta.push(tRoot('SdrDecoderPocsag.func', { func: row.func }));
    if (has(`SdrDecoderPocsag.kinds.${row.kind}`)) meta.push(tRoot(`SdrDecoderPocsag.kinds.${row.kind}`));
    if (row.truncated === true && has('SdrDecoderPocsag.truncated')) meta.push(tRoot('SdrDecoderPocsag.truncated'));
  }
  // A NAVTEX message's header (station, subject in words, serial), lost characters, incomplete.
  if (typeof row.station === 'string' && typeof row.subject === 'string' && typeof row.serial === 'string' && has('SdrDecoderNavtex.header')) {
    const subject = has(`SdrDecoderNavtex.subjectNames.${row.subject}`) ? tRoot(`SdrDecoderNavtex.subjectNames.${row.subject}`) : row.subject;
    meta.push(tRoot('SdrDecoderNavtex.header', { station: row.station, subject, serial: row.serial }));
    if (row.errors > 0) meta.push(tRoot('SdrDecoderNavtex.errors', { count: row.errors }));
    if (row.complete === false) meta.push(tRoot('SdrDecoderNavtex.incomplete'));
  }
  // A DSC distress call's nature and position after the MMSI.
  if (typeof row.labelKey === 'string' && row.labelKey.startsWith('SdrDecoderDsc.kinds.')) {
    const nature = DSC_NATURES[row.nature];
    if (nature && has(`SdrDecoderDsc.natures.${nature}`)) meta.push(tRoot(`SdrDecoderDsc.natures.${nature}`));
    if (Number.isFinite(row.lat) && Number.isFinite(row.lon)) {
      meta.push(`${dscDm(row.lat, 2, 'N', 'S')} ${dscDm(row.lon, 3, 'E', 'W')}${typeof row.utc === 'string' && row.utc ? ` ${row.utc} UTC` : ''}`);
    }
  }
  if (row.bcsOk === false && has('SdrDecoderAcars.bcsFailed')) meta.push(tRoot('SdrDecoderAcars.bcsFailed'));
  if (row.incomplete === true && has('SdrDecoderAcars.incomplete')) meta.push(tRoot('SdrDecoderAcars.incomplete'));
  // An SSR Mode A/C reply row (kind 'modeAC'): the code as its
  // text, the reply count, SPI, the matched aircraft and the Mode C
  // altitude as its meta. The row carries no address or position.
  if (row.kind === 'modeAC' && typeof row.code === 'string' && has('SdrDecoderAdsb.modeAc.code')) {
    text = tRoot('SdrDecoderAdsb.modeAc.code', { code: row.code });
    if (Number.isInteger(row.count) && row.count > 0 && has('SdrDecoderAdsb.modeAc.count')) {
      meta.push(tRoot('SdrDecoderAdsb.modeAc.count', { count: row.count }));
    }
    if (row.spi === true && has('SdrDecoderAdsb.modeAc.spi')) meta.push(tRoot('SdrDecoderAdsb.modeAc.spi'));
    if (typeof row.matched === 'string' && row.matched !== '' && has('SdrDecoderAdsb.modeAc.matched')) {
      meta.push(tRoot('SdrDecoderAdsb.modeAc.matched', { icao: row.matched }));
    }
    if (Number.isFinite(row.altitudeFt) && has('SdrDecoderAdsb.modeAc.ifModeC')) {
      meta.push(tRoot('SdrDecoderAdsb.modeAc.ifModeC', { altitude: row.altitudeFt }));
    }
  }
  return { text, meta: meta.join(' · ') };
}
