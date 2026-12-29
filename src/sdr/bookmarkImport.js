// Bookmark file import/export (Side panel → Import).
//
// Five formats, detected from content (never from the extension — a GQRX
// export is also called *.csv):
//
// - app:    this app's own JSON ({ type, version: 1, bookmarks: [...] });
//           the only format that carries scenes (kind 'scene' + scene).
// - sdrpp:  SDR++ frequency_manager_config.json
//           ({ lists: { name: { showOnWaterfall, bookmarks: { name:
//           { frequency, bandwidth, mode } } } } }, mode = index into
//           NFM/WFM/AM/DSB/USB/CW/LSB/RAW).
// - sdrsharp: SDR# frequencies.xml (<MemoryEntry> with Name, Frequency
//           in Hz, DetectorType, FilterBandwidth, GroupName, Shift).
// - gqrx:   GQRX bookmarks.csv (a `name ; #colour` tag section, one blank
//           line, then `Hz ; name ; modulation ; bwHz ; tag,tag` rows).
// - csv:    generic delimited text (header row with a frequency column,
//           or headerless: frequency first, name/mode/bandwidth/group
//           after it).
//
// Only the file layouts above were taken from those programs (format
// facts, verified against their repos); every line of parsing code here
// is original. GQRX tag colours are dropped (our six swatches have no
// hex equivalents in JS); SDR# IsFavourite is dropped (no equivalent);
// an SDR# repeater Shift is kept in the notes, the bookmark stays on
// the receive frequency.

import { isVfoMode } from '@/sdr/vfo/demod-factory';

export const BOOKMARK_EXPORT_TYPE = 'ats-mini-controller/bookmarks';
export const BOOKMARK_EXPORT_VERSION = 1;

export const BOOKMARK_IMPORT_FORMATS = ['app', 'sdrpp', 'sdrsharp', 'gqrx', 'csv'];

// GQRX modulation combo strings (dockrxopt.cpp), in combo order.
const GQRX_MODES = {
  'demod off': null,
  'raw i/q': 'raw',
  am: 'am',
  'am-sync': 'sam',
  lsb: 'lsb',
  usb: 'usb',
  'cw-l': 'cw',
  'cw-u': 'cwr',
  'narrow fm': 'nfm',
  'wfm (mono)': 'wfm',
  'wfm (stereo)': 'wfm',
  'wfm (oirt)': 'wfm',
};

// SDR# DetectorType values → VFO modes (anything else keeps the VFO mode).
const SDRSHARP_MODES = {
  NFM: 'nfm',
  WFM: 'wfm',
  AM: 'am',
  DSB: 'dsb',
  USB: 'usb',
  CW: 'cw',
  LSB: 'lsb',
  RAW: 'raw',
};

// SDR++ demodModeListTxt order: NFM/WFM/AM/DSB/USB/CW/LSB/RAW.
const SDRPP_MODES = ['nfm', 'wfm', 'am', 'dsb', 'usb', 'cw', 'lsb', 'raw'];

// Generic-CSV mode cell: lowercase, spaces/dashes/underscores stripped.
const CSV_MODE_ALIASES = {
  fm: 'nfm',
  nfm: 'nfm',
  narrowfm: 'nfm',
  wfm: 'wfm',
  widefm: 'wfm',
  am: 'am',
  amsync: 'sam',
  sam: 'sam',
  ams: 'sam',
  dsb: 'dsb',
  usb: 'usb',
  lsb: 'lsb',
  dig: 'dig',
  cw: 'cw',
  cwl: 'cw',
  cwu: 'cwr',
  cwr: 'cwr',
  ncw: 'ncw',
  ncwr: 'ncwr',
  fsk: 'fsk',
  fskr: 'fskr',
  rtty: 'rtty',
  rttyr: 'rttyr',
  raw: 'raw',
  iq: 'iq',
};

const CSV_FREQ_COLUMNS = ['freq', 'frequency', 'freqhz', 'frequencyhz', 'freq_hz', 'mhz', 'khz', 'hz'];
const CSV_NAME_COLUMNS = ['name', 'title', 'label', 'station'];
const CSV_MODE_COLUMNS = ['mode', 'modulation', 'detector', 'detectortype'];
const CSV_BW_COLUMNS = ['bw', 'bandwidth', 'bandwidthhz', 'filterbandwidth', 'filter'];
const CSV_GROUP_COLUMNS = ['group', 'groupname', 'list', 'folder'];
const CSV_TAGS_COLUMNS = ['tags', 'tag'];
const CSV_NOTES_COLUMNS = ['notes', 'note', 'comment', 'description'];

const normaliseCell = value => String(value ?? '').trim().toLowerCase().replace(/[\s\-_]/g, '');

function parseCountedNumber(text) {
  const value = Number.parseFloat(String(text).replace(/[\s']/g, ''));
  return Number.isFinite(value) ? value : null;
}

// A frequency cell: plain Hz, or a unit suffix (145.5M, 7074k, 88.1m).
// `unitHint` (from a header like "MHz") applies when there is no suffix.
function parseFreqCell(text, unitHint = '') {
  const clean = String(text ?? '').replace(/[\s']/g, '').replace(',', '.');
  if (clean === '') return null;
  const match = clean.match(/^([0-9]*\.?[0-9]+)([a-zA-Z]*)$/);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const suffix = (match[2] || unitHint).toLowerCase();
  const mult = suffix.startsWith('g') ? 1e9 : suffix.startsWith('m') ? 1e6 : suffix.startsWith('k') ? 1e3 : 1;
  return Math.round(value * mult);
}

function parseBwCell(text) {
  const clean = String(text ?? '').replace(/[\s']/g, '').replace(',', '.');
  if (clean === '') return null;
  const match = clean.match(/^([0-9]*\.?[0-9]+)([a-zA-Z]*)$/);
  if (!match) return null;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.round(value * (match[2].toLowerCase().startsWith('k') ? 1000 : 1));
}

// Every draft says what it is: 'frequency', or 'scene' (a saved receiver),
// which only this app's own JSON can carry (parseAppJson passes it;
// no other format reads a kind, so none of them ever makes a scene).
function draftEntry({ freqHz, name, mode = null, kind = 'frequency', ...extras }) {
  if (!Number.isFinite(freqHz) || freqHz <= 0) return null;
  if (typeof name !== 'string' || name.trim() === '') return null;
  return {
    kind: kind === 'scene' ? 'scene' : 'frequency',
    freqHz: Math.round(freqHz),
    name: name.trim(),
    mode: typeof mode === 'string' && isVfoMode(mode) ? mode : null,
    ...extras,
  };
}

// --- format detection -------------------------------------------------

function looksLikeXml(text) {
  return /^\s*(<\?xml|<[A-Za-z!])/.test(text);
}

function gqrxRowCount(text) {
  return text.split(/\r?\n/).filter(line => {
    const cells = line.split(';');
    return cells.length === 5 && /^\d+$/.test(cells[0].trim());
  }).length;
}

/**
 * Detect the bookmark format from content. Returns the format id, or
 * null when the text matches nothing we read (the parse step reports
 * the reason).
 */
export function detectBookmarkFormat(input) {
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  if (text.trim() === '') return null;
  if (looksLikeXml(text)) return /memory/i.test(text) ? 'sdrsharp' : null;
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      if (parsed.type === BOOKMARK_EXPORT_TYPE) return 'app';
      if (parsed.lists && typeof parsed.lists === 'object') return 'sdrpp';
    }
    return null;
  }
  if (text.includes(';') && gqrxRowCount(text) > 0) return 'gqrx';
  if (/[,;\t]/.test(text) || /^[\s\d.,']+$/.test(text)) return 'csv';
  return null;
}

// --- the app's own JSON -----------------------------------------------

function parseAppJson(obj) {
  if (obj.version !== BOOKMARK_EXPORT_VERSION) return { entries: [], skipped: 0, error: 'version' };
  const rows = Array.isArray(obj.bookmarks) ? obj.bookmarks : [];
  const entries = [];
  let skipped = 0;
  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      skipped += 1;
      continue;
    }
    // Stored ids never survive an import: a file merged twice would
    // otherwise hand two rows the same identity. A scene row brings its
    // receiver along; the service checks it whole (a damaged one is
    // skipped there, as in storage). A row without a kind is from a file
    // written before scenes: a frequency bookmark.
    const isScene = row.kind === 'scene';
    const entry = draftEntry({
      kind: isScene ? 'scene' : 'frequency',
      ...(isScene ? { scene: row.scene } : {}),
      freqHz: row.freqHz,
      name: row.name,
      mode: row.mode,
      bandwidthHz: row.bandwidthHz,
      squelchDb: row.squelchDb,
      group: row.group,
      tags: row.tags,
      colour: row.colour,
      notes: row.notes,
      showOnSpectrum: row.showOnSpectrum,
      includeInScan: row.includeInScan,
    });
    if (entry) entries.push(entry);
    else skipped += 1;
  }
  return { entries, skipped, error: null };
}

function parseSdrppJson(obj) {
  const entries = [];
  let skipped = 0;
  const lists = obj.lists && typeof obj.lists === 'object' ? obj.lists : {};
  for (const [listName, list] of Object.entries(lists)) {
    if (!list || typeof list !== 'object') continue;
    const rows = list.bookmarks && typeof list.bookmarks === 'object' ? list.bookmarks : {};
    for (const [name, row] of Object.entries(rows)) {
      if (!row || typeof row !== 'object') {
        skipped += 1;
        continue;
      }
      const entry = draftEntry({
        freqHz: typeof row.frequency === 'number' ? row.frequency : parseCountedNumber(row.frequency),
        name,
        mode: Number.isInteger(row.mode) ? SDRPP_MODES[row.mode] ?? null : null,
        bandwidthHz: typeof row.bandwidth === 'number' ? row.bandwidth : parseCountedNumber(row.bandwidth),
        group: listName,
        showOnSpectrum: list.showOnWaterfall,
      });
      if (entry) entries.push(entry);
      else skipped += 1;
    }
  }
  return { entries, skipped, error: null };
}

// --- SDR# frequencies.xml ----------------------------------------------

const normaliseTag = name => String(name ?? '').toLowerCase().replace(/[^a-z]/g, '');

function tagDistance(a, b) {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const next = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = next;
    }
  }
  return prev[b.length];
}

// Lenient on purpose: some exports in the wild carry a misspelled entry
// tag (the "/MemoryEntry" typo), so anything within two edits of
// "memoryentry" counts. The plural root ("memoryentries", distance 3)
// and short tags stay out.
const isEntryTag = name => {
  const tag = normaliseTag(name);
  return tag === 'memoryentry' || (tag.length >= 10 && tagDistance(tag, 'memoryentry') <= 2);
};

function childText(entry, names) {
  const wanted = new Set(names.map(normaliseTag));
  for (const child of entry.children ?? []) {
    if (wanted.has(normaliseTag(child.tagName ?? child.nodeName))) return (child.textContent ?? '').trim();
  }
  return '';
}

function shapeSdrsharpEntry(fields) {
  const shiftHz = Number.parseInt(fields.shift, 10);
  const notes = [];
  if (Number.isFinite(shiftHz) && shiftHz !== 0) {
    const khz = Math.abs(shiftHz) / 1000;
    const num = Number.isInteger(khz) ? String(khz) : String(Math.round(khz * 100) / 100);
    notes.push(`Shift: ${shiftHz > 0 ? '+' : '−'}${num} kHz`);
  }
  // The entry keeps the receive frequency; the repeater shift is a note.
  return draftEntry({
    freqHz: parseCountedNumber(fields.frequency),
    name: fields.name,
    mode: SDRSHARP_MODES[String(fields.detectortype ?? '').trim().toUpperCase()] ?? null,
    bandwidthHz: parseCountedNumber(fields.filterbandwidth),
    group: fields.groupname,
    notes: notes.join('\n'),
  });
}

function parseSdrsharpDom(text) {
  let dom = null;
  try {
    dom = new DOMParser().parseFromString(text, 'text/xml');
  } catch {
    return null;
  }
  if (!dom || dom.getElementsByTagName('parsererror').length > 0) return null;
  return [...dom.getElementsByTagName('*')].filter(el => isEntryTag(el.tagName)).map(el => ({
    name: childText(el, ['name']),
    frequency: childText(el, ['frequency']),
    detectortype: childText(el, ['detectortype', 'detector', 'mode']),
    filterbandwidth: childText(el, ['filterbandwidth', 'bandwidth']),
    groupname: childText(el, ['groupname', 'group']),
    shift: childText(el, ['shift']),
  }));
}

// A mismatched tag (the typo above, unclosed by its partner) fails the
// whole DOM parse, so a failed document falls back to a block scan: each
// entry-shaped element is read on its own and a broken neighbour cannot
// sink the file. The opener and the closer only both have to look like
// an entry tag — they do not have to match each other.
function parseSdrsharpRegex(text) {
  // Openers and closers pair up in document order (a single pair regex
  // would swallow a broken entry together with its healthy neighbour).
  const opens = [];
  const openRe = /<([A-Za-z][^<>\s/]*)\b[^>]*>/g;
  let tag;
  while ((tag = openRe.exec(text)) !== null) {
    if (!tag[0].endsWith('/>') && isEntryTag(tag[1])) opens.push(tag.index + tag[0].length);
  }
  const closes = [];
  const closeRe = /<\/([A-Za-z][^<>\s/]*)\s*>/g;
  while ((tag = closeRe.exec(text)) !== null) {
    if (isEntryTag(tag[1])) closes.push(tag.index);
  }
  const blocks = [];
  let ci = 0;
  for (const start of opens) {
    while (ci < closes.length && closes[ci] < start) ci++;
    if (ci < closes.length) {
      blocks.push(text.slice(start, closes[ci]));
      ci++;
    }
  }
  return blocks.map(body => {
    const fields = {};
    const fieldRe = /<([A-Za-z][^<>\s/]*)[^>]*>([^<]*)<\/\1\s*>/g;
    let field;
    while ((field = fieldRe.exec(body)) !== null) {
      fields[normaliseTag(field[1])] = (field[2] ?? '').trim();
    }
    return {
      name: fields.name ?? '',
      frequency: fields.frequency ?? '',
      detectortype: fields.detectortype ?? fields.detector ?? fields.mode ?? '',
      filterbandwidth: fields.filterbandwidth ?? fields.bandwidth ?? '',
      groupname: fields.groupname ?? fields.group ?? '',
      shift: fields.shift ?? '',
    };
  });
}

function parseSdrsharp(text) {
  const rows = parseSdrsharpDom(text) ?? parseSdrsharpRegex(text);
  const entries = [];
  let skipped = 0;
  for (const row of rows) {
    // XML entities in the regex path stay encoded; the DOM path (the
    // common one) decodes them, so only the fallback pays this tax.
    const entry = shapeSdrsharpEntry(row);
    if (entry) entries.push(entry);
    else skipped += 1;
  }
  return { entries, skipped, error: null };
}

// --- GQRX bookmarks.csv -------------------------------------------------

function parseGqrx(text) {
  const lines = text.split(/\r?\n/);
  const blank = lines.findIndex(line => line.trim() === '');
  // GQRX proper reads tags until the first blank line and bookmarks
  // after it; a file without the blank line is read whole (a hand-made
  // list still imports instead of failing GQRX-strict with zero rows).
  const rows = (blank < 0 ? lines : lines.slice(blank + 1)).filter(
    line => line.trim() !== '' && !line.trimStart().startsWith('#'),
  );
  const entries = [];
  let skipped = 0;
  for (const line of rows) {
    const cells = line.split(';');
    if (cells.length !== 5) {
      skipped += 1;
      continue;
    }
    const entry = draftEntry({
      freqHz: parseCountedNumber(cells[0]),
      name: cells[1].trim(),
      mode: GQRX_MODES[cells[2].trim().toLowerCase()] ?? null,
      bandwidthHz: parseCountedNumber(cells[3]),
      tags: cells[4].split(',').map(tag => tag.trim()).filter(tag => tag !== ''),
    });
    if (entry) entries.push(entry);
    else skipped += 1;
  }
  return { entries, skipped, error: null };
}

// --- generic CSV ---------------------------------------------------------

function splitDelimited(line, delimiter) {
  const cells = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else quoted = false;
      } else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === delimiter) {
      cells.push(cell);
      cell = '';
    } else cell += char;
  }
  cells.push(cell);
  return cells.map(c => c.trim());
}

function pickColumn(header, names) {
  const cells = header.map(normaliseCell);
  for (const name of names) {
    const at = cells.indexOf(name);
    if (at >= 0) return at;
  }
  return -1;
}

function headerUnit(headerCell) {
  const norm = normaliseCell(headerCell);
  if (norm === 'mhz') return 'm';
  if (norm === 'khz') return 'k';
  return '';
}

function defaultCsvName(freqHz) {
  const mhz = freqHz / 1e6;
  const num = Number.isInteger(mhz) ? String(mhz) : String(Math.round(mhz * 1e6) / 1e6);
  return `${num} MHz`;
}

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter(line => line.trim() !== '' && !line.trimStart().startsWith('#'));
  if (lines.length === 0) return { entries: [], skipped: 0, error: 'empty' };
  const first = lines[0];
  const counts = [',', ';', '\t'].map(d => ({ d, n: first.split(d).length - 1 }));
  const delimiter = counts.some(c => c.n > 0)
    ? counts.reduce((a, b) => (b.n > a.n ? b : a)).d
    : null;
  const rows = delimiter ? lines.map(line => splitDelimited(line, delimiter)) : lines.map(line => [line.trim()]);
  const headerCells = rows[0];
  const knownHeader = headerCells.some(cell =>
    [...CSV_FREQ_COLUMNS, ...CSV_NAME_COLUMNS, ...CSV_MODE_COLUMNS, ...CSV_BW_COLUMNS,
      ...CSV_GROUP_COLUMNS, ...CSV_TAGS_COLUMNS, ...CSV_NOTES_COLUMNS].includes(normaliseCell(cell)),
  );
  const tagSplit = new RegExp(`[${delimiter === ';' ? '' : ';'}${delimiter === ',' ? '' : ','}|]+`);
  const entries = [];
  let skipped = 0;

  const shapeRow = cells => {
    let freqHz;
    let name;
    let mode = null;
    let bandwidthHz = null;
    let group = '';
    let tags = [];
    let notes = '';
    if (knownHeader) {
      const freqAt = pickColumn(headerCells, CSV_FREQ_COLUMNS);
      if (freqAt < 0) return 'nofreq';
      freqHz = parseFreqCell(cells[freqAt], headerUnit(headerCells[freqAt]));
      const nameAt = pickColumn(headerCells, CSV_NAME_COLUMNS);
      name = nameAt >= 0 && (cells[nameAt] ?? '').trim() !== '' ? cells[nameAt] : null;
      const modeAt = pickColumn(headerCells, CSV_MODE_COLUMNS);
      if (modeAt >= 0) mode = CSV_MODE_ALIASES[normaliseCell(cells[modeAt])] ?? null;
      const bwAt = pickColumn(headerCells, CSV_BW_COLUMNS);
      if (bwAt >= 0) bandwidthHz = parseBwCell(cells[bwAt]);
      const groupAt = pickColumn(headerCells, CSV_GROUP_COLUMNS);
      if (groupAt >= 0) group = cells[groupAt] ?? '';
      const tagsAt = pickColumn(headerCells, CSV_TAGS_COLUMNS);
      if (tagsAt >= 0) tags = String(cells[tagsAt] ?? '').split(tagSplit).map(t => t.trim()).filter(t => t !== '');
      const notesAt = pickColumn(headerCells, CSV_NOTES_COLUMNS);
      if (notesAt >= 0) notes = cells[notesAt] ?? '';
    } else {
      freqHz = parseFreqCell(cells[0]);
      name = (cells[1] ?? '').trim() !== '' ? cells[1] : null;
      if (cells[2] !== undefined) mode = CSV_MODE_ALIASES[normaliseCell(cells[2])] ?? null;
      if (cells[3] !== undefined) bandwidthHz = parseBwCell(cells[3]);
      if (cells[4] !== undefined) group = cells[4];
    }
    if (!Number.isFinite(freqHz) || freqHz <= 0) return null;
    return draftEntry({ freqHz, name: name ?? defaultCsvName(freqHz), mode, bandwidthHz, group, tags, notes });
  };

  const body = knownHeader ? rows.slice(1) : rows;
  for (const cells of body) {
    const shaped = shapeRow(cells);
    if (shaped === 'nofreq') return { entries: [], skipped: 0, error: 'nofreq' };
    if (shaped) entries.push(shaped);
    else skipped += 1;
  }
  return { entries, skipped, error: null };
}

// --- entry point + export --------------------------------------------------

/**
 * Parse a bookmark file's text. Returns { format, entries, skipped,
 * error }: entries are id-less drafts (the service validates, shapes
 * and numbers them); error is null on success, else one of
 * 'empty' | 'syntax' | 'unknown' | 'version' | 'nofreq'.
 */
export function parseBookmarkFile(input) {
  const text = String(input ?? '').replace(/^\uFEFF/, '');
  if (text.trim() === '') return { format: null, entries: [], skipped: 0, error: 'empty' };
  const format = detectBookmarkFormat(text);
  if (format === 'app' || format === 'sdrpp') {
    let obj = null;
    try {
      obj = JSON.parse(text);
    } catch {
      return { format: null, entries: [], skipped: 0, error: 'syntax' };
    }
    const parsed = format === 'app' ? parseAppJson(obj) : parseSdrppJson(obj);
    return { format, ...parsed };
  }
  if (format === 'sdrsharp') return { format, ...parseSdrsharp(text) };
  if (format === 'gqrx') return { format, ...parseGqrx(text) };
  if (format === 'csv') return { format, ...parseCsv(text) };
  if (text.trimStart().startsWith('{') || text.trimStart().startsWith('[')) {
    return { format: null, entries: [], skipped: 0, error: 'syntax' };
  }
  return { format: null, entries: [], skipped: 0, error: 'unknown' };
}

/**
 * This app's export JSON: portable (no stored ids), re-importable. The
 * version stays 1: `kind` and `scene` are additive. A scene's row is also
 * a whole bookmark at the scene's centre (freqHz, no mode, no width or
 * squelch, hidden from the spectrum and the scan), so a reader without
 * scene support, this app before scenes included, imports it as that
 * frequency bookmark and ignores the receiver.
 */
export function serializeBookmarks(bookmarks) {
  return JSON.stringify(
    {
      type: BOOKMARK_EXPORT_TYPE,
      version: BOOKMARK_EXPORT_VERSION,
      exportedAt: new Date().toISOString(),
      bookmarks: (Array.isArray(bookmarks) ? bookmarks : []).map(bm => {
        const scene = bm.kind === 'scene' && bm.scene && typeof bm.scene === 'object' ? bm.scene : null;
        return {
          kind: scene ? 'scene' : 'frequency',
          freqHz: bm.freqHz,
          mode: bm.mode ?? null,
          name: bm.name,
          bandwidthHz: bm.bandwidthHz ?? null,
          squelchDb: bm.squelchDb ?? null,
          group: bm.group,
          tags: bm.tags ?? [],
          colour: bm.colour,
          notes: bm.notes ?? '',
          showOnSpectrum: bm.showOnSpectrum !== false,
          includeInScan: bm.includeInScan !== false,
          ...(scene
            ? {
              scene: {
                centerHz: scene.centerHz,
                sampleRate: scene.sampleRate,
                decimation: scene.decimation,
                activeIndex: scene.activeIndex,
                vfos: Array.isArray(scene.vfos) ? scene.vfos.map(vfo => ({ ...vfo })) : [],
              },
            }
            : {}),
        };
      }),
    },
    null,
    2,
  );
}
