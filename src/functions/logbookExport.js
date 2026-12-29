// CSV and ADIF serialization for the local logbook. Pure and dependency-free so
// it can be exercised by plain-Node scripts (see scripts/test-logbook.mjs).

const CSV_HEADER = 'utc,freq_khz,band,mode,bandwidth,rssi,snr,station,grid,notes';

function csvCell(value) {
  const s = String(value ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function isoUtc(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function toCsv(entries) {
  const rows = entries.map(e =>
    [
      isoUtc(e.utc),
      (e.freqHz / 1000).toFixed(3),
      e.bandName,
      e.mode,
      e.bandwidth,
      e.rssi,
      e.snr,
      e.station,
      e.grid,
      e.notes,
    ]
      .map(csvCell)
      .join(',')
  );
  return [CSV_HEADER, ...rows].join('\r\n');
}

const encoder = new TextEncoder();

// ADIF encodes each field as <NAME:BYTE_LENGTH>VALUE, or
// <NAME:BYTE_LENGTH:TYPE>VALUE when a data-type indicator is given — the
// length is in bytes, so a station name outside ASCII must be measured after
// UTF-8 encoding.
//
// The indicator is optional for the ENUMERATED fields of the spec, whose types
// an importer already knows, and the spec says it SHOULD be present on
// application-defined fields, whose types it cannot know. Only the two
// APP_ATSMINI_* fields below pass one.
function adifField(name, value, type) {
  const s = String(value ?? '');
  if (!s) return '';
  const bytes = encoder.encode(s).length;
  return type ? `<${name}:${bytes}:${type}>${s}` : `<${name}:${bytes}>${s}`;
}

function adifDate(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}`;
}

function adifTime(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
}

// One line for ADIF COMMENT (String type — no line breaks allowed): every
// run of CR/LF collapses to a single '; ' separator.
function flattenNote(notes) {
  return String(notes ?? '').replace(/[\r\n]+/g, '; ');
}

// ADIF's MODE enumeration has no LSB/USB — sideband is a SUBMODE of SSB.
// AM, FM and CW (RESONIK) are modes in their own right.
// FT8 is a MODE too, but FT4 is a SUBMODE of MFSK (ADIF 3.1 enumerations;
// an SDR decoder spot).
function adifMode(mode) {
  if (mode === 'LSB' || mode === 'USB') {
    return adifField('MODE', 'SSB') + adifField('SUBMODE', mode);
  }
  if (mode === 'FT4') return adifField('MODE', 'MFSK') + adifField('SUBMODE', 'FT4');
  return adifField('MODE', mode);
}

export function toAdif(entries, createdAtMs) {
  // BAND is deliberately absent from every record: the ADIF enumeration covers
  // amateur bands only, and a value outside it breaks the importer. Broadcast
  // shortwave frequencies have no legal BAND value, so importers derive the
  // band from FREQ instead.
  const header = [
    'ATS Mini Controller logbook export',
    adifField('ADIF_VER', '3.1.6'),
    adifField('PROGRAMID', 'ATS Mini Controller'),
    adifField('CREATED_TIMESTAMP', `${adifDate(createdAtMs)} ${adifTime(createdAtMs)}`),
    '<EOH>',
    '',
  ].join('\n');

  const records = entries.map(e =>
    [
      adifField('QSO_DATE', adifDate(e.utc)),
      adifField('TIME_ON', adifTime(e.utc)),
      adifField('FREQ', (e.freqHz / 1e6).toFixed(6)),
      adifMode(e.mode),
      // CALL carries the broadcaster name. The field was designed for a
      // callsign, but this is established SWL practice and the field importers
      // actually display.
      adifField('CALL', e.station),
      adifField('MY_GRIDSQUARE', e.grid),
      adifField('SWL', 'Y'),
      // COMMENT, not NOTES: both are standard ADIF fields for free text, but
      // COMMENT is the one every importer displays. Its ADIF data type
      // (String) forbids line breaks, so a multiline note is flattened —
      // each run of line breaks becomes '; ' — rather than emitted as
      // NOTES, which many importers never show. The CSV export keeps the
      // note verbatim (csvCell quotes line breaks), so nothing is lost.
      // adifField drops the field when the note is empty, like CALL above.
      adifField('COMMENT', flattenNote(e.notes)),
      // `N` (Number) rather than the default String: these two are
      // application-defined, so nothing in the ADIF specification tells an
      // importer what they hold, and a strict importer that treats an
      // untyped field as text will not compare or chart them.
      adifField('APP_ATSMINI_RSSI', e.rssi, 'N'),
      adifField('APP_ATSMINI_SNR', e.snr, 'N'),
      '<EOR>',
    ].join('')
  );

  // No records means the header IS the file. Emitting `${header}\n` for an
  // empty log appended a blank line after <EOH> — legal, since ADIF ignores
  // anything it cannot parse, but it made an empty export and a one-record
  // export differ by something other than the record.
  if (records.length === 0) return header;
  return `${header}${records.join('\n')}\n`;
}
