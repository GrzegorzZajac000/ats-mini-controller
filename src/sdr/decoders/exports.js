// App code (not a port).
// Follows: RFC 4180 (CSV), OGC KML 2.2, GPX 1.1 (topografix.com/GPX/1/1),
// ADIF 3.1.6 (through the logbook's writer).
// The decoder exports: pure
// builders over a DecoderOutput's view, and exportOutput (every
// registered decoder's output may leave as a file).
import { toAdif } from '../../functions/logbookExport.js';
import { csvCell, csvText } from '../csv.js';
import { canExport } from './legal.js';

const NUMERIC = new Set(['hz', 'int', 'num', 'km', 'deg']);

const isoUtc = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

function xml(value) {
  return String(value ?? '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
}

function cellOut(kind, value) {
  if (value === null || value === undefined || value === '') return '';
  if (kind === 'time') return Number.isFinite(value) ? isoUtc(value) : csvText(value);
  if (NUMERIC.has(kind)) return Number.isFinite(value) ? String(value) : csvText(value);
  return csvText(value);
}

/**
 * View keys that stay on the screen: DAB's now-playing panel
 * (its label text, status and any slideshow image) is for the screen; a
 * file carries the table, whose `dls` cell is the one text kept.
 * The LRPT status and any planes; images never leave as JSON (PNG
 * is the image view's own Save).
 */
export const LIVE_VIEW_KEYS = Object.freeze(['nowPlaying', 'planes', 'lrpt']);

/**
 * The part of a view a file carries: the view without LIVE_VIEW_KEYS.
 * Every row leaves (no row or field is
 * live only any more). Every exporter, the Logbook and the bridge read
 * this, never the live view.
 */
export function exportableView(view) {
  if (!view || typeof view !== 'object') return view;
  const out = { ...view };
  for (const key of LIVE_VIEW_KEYS) delete out[key];
  return out;
}

/** Header = the column keys; one CRLF line per row; text cells formula-guarded, numbers as they are. */
export function toDecoderCsv(columns, rows) {
  const head = columns.map(c => csvCell(c.key)).join(',');
  const lines = rows.map(row => columns.map(c => cellOut(c.kind, row.cells?.[c.key])).join(','));
  return [head, ...lines].join('\r\n');
}

function coordsOf(track) {
  return (track.coords ?? []).filter(c => Number.isFinite(c[0]) && Number.isFinite(c[1]));
}

/** KML 2.2: one Placemark with a LineString per track (lon,lat order, as KML wants). */
export function toKml(tracks, { name = 'ATS Mini Controller' } = {}) {
  const marks = tracks.map(track => {
    const coords = coordsOf(track).map(([lat, lon]) => `${lon},${lat}`).join(' ');
    return `<Placemark><name>${xml(track.label ?? track.key)}</name><LineString><coordinates>${coords}</coordinates></LineString></Placemark>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>${xml(name)}</name>${marks.join('')}</Document></kml>\n`;
}

/** GPX 1.1: one trk per track, its points with their UTC times. */
export function toGpx(tracks, { name = 'ATS Mini Controller' } = {}) {
  const trks = tracks.map(track => {
    const pts = coordsOf(track).map(([lat, lon, atMs]) => (Number.isFinite(atMs)
      ? `<trkpt lat="${lat}" lon="${lon}"><time>${isoUtc(atMs)}</time></trkpt>`
      : `<trkpt lat="${lat}" lon="${lon}"/>`)).join('');
    return `<trk><name>${xml(track.label ?? track.key)}</name><trkseg>${pts}</trkseg></trk>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="ATS Mini Controller" xmlns="http://www.topografix.com/GPX/1/1"><metadata><name>${xml(name)}</name></metadata>${trks.join('')}</gpx>\n`;
}

/** The output as JSON (the image's pixels as a plain array). */
export function toJson(output) {
  return JSON.stringify(output, (key, value) => (value instanceof Uint8ClampedArray ? Array.from(value) : value), 2);
}

/**
 * Heard calls as logbook entries in ADIF (received only: SWL): one entry per
 * call, mode and MHz, the first heard (a station calls CQ every other slot).
 */
export function toDecoderAdif(spots, createdAtMs) {
  const seen = new Set();
  const once = spots.filter(s => {
    const key = `${s.call}|${s.mode}|${Math.floor(s.freqHz / 1e6)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const entries = once.map(s => ({
    utc: s.atMs,
    freqHz: s.freqHz,
    mode: String(s.mode ?? '').toUpperCase(),
    station: s.call,
    grid: '',
    notes: s.grid ? `grid ${s.grid}` : '',
  }));
  return toAdif(entries, createdAtMs);
}

function stamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

const TYPES = Object.freeze({
  csv: 'text/csv;charset=utf-8',
  kml: 'application/vnd.google-earth.kml+xml',
  gpx: 'application/gpx+xml',
  adif: 'text/plain;charset=utf-8',
  json: 'application/json',
});
const EXT = Object.freeze({ csv: 'csv', kml: 'kml', gpx: 'gpx', adif: 'adi', json: 'json' });

/** `ats-sdr-<id>-<yyyymmddThhmmssZ>.<ext>` */
export function exportFileName(id, format, atMs) {
  return `ats-sdr-${id}-${stamp(atMs)}.${EXT[format] ?? format}`;
}

/**
 * One file of a decoder's output. An output of no registered class is
 * refused (`legal`); a format with nothing to write is `empty`. PNG is the image
 * view's own (canvas.toBlob), not built here.
 * @returns {{ ok: true, blob: Blob, fileName: string } | { ok: false, reason: 'legal'|'format'|'empty' }}
 */
export function exportOutput(output, format, { nowMs = Date.now() } = {}) {
  if (!output || !canExport(output)) return { ok: false, reason: 'legal' };
  if (!Object.hasOwn(TYPES, format)) return { ok: false, reason: 'format' };
  // The output's image planes never reach a file.
  const { planes, truncated, ...rest } = output;
  void planes;
  void truncated;
  output = { ...rest, view: exportableView(output.view ?? {}) };
  const view = output.view;
  let text = null;
  if (format === 'csv') {
    if (view.table?.rows?.length) text = toDecoderCsv(view.table.columns, view.table.rows);
    else if (view.list?.rows?.length) {
      text = toDecoderCsv(
        [{ key: 'time_utc', kind: 'time' }, { key: 'frequency_hz', kind: 'hz' }, { key: 'text', kind: 'text' }],
        view.list.rows.map(r => ({ cells: { time_utc: r.atMs, frequency_hz: r.freqHz, text: r.text } })),
      );
    }
  } else if (format === 'kml' || format === 'gpx') {
    const tracks = view.map?.tracks?.filter(t => coordsOf(t).length > 0) ?? [];
    if (tracks.length) text = format === 'kml' ? toKml(tracks, { name: output.id }) : toGpx(tracks, { name: output.id });
  } else if (format === 'adif') {
    if (view.spots?.length) text = toDecoderAdif(view.spots, nowMs);
  } else {
    text = toJson(output);
  }
  if (text === null) return { ok: false, reason: 'empty' };
  return { ok: true, blob: new Blob([text], { type: TYPES[format] }), fileName: exportFileName(output.id, format, nowMs) };
}
