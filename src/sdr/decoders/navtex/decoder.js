// App code (not a port).
// Written from ITU-R M.476-5, M.625-4 and M.540-2.
//
// The `navtex` decoder on the `iq`
// tap at about 2 kS/s, one channel per instance (a multi-channel run has one per
// frequency): fsk100 → hard bits → SITOR-B FEC (phasing, DX/RX merge) →
// ITA2 → the M.540-2 message layer. A message is shown only when its
// preamble B1–B4 came through without an error (Annex II §3); a repeat of
// a message already received satisfactorily within 24 h of stream time is
// not shown again (§4, §5) unless B3B4 = 00 (§6); the station and subject
// filters never hide A, B, D or L, nor B3B4 = 00 (Annex I §6.4, Annex II
// §2.1.2); every hidden message is counted (`notShown`, `duplicates`).
import { createFsk100 } from '../fsk/fsk100.js';
import { createIta2 } from '../sitor/code476.js';
import { createFecB } from '../sitor/fecB.js';
import { MANDATORY_SUBJECTS, createMessageAssembler } from './header.js';

export const MAX_ROWS = 200;
/** Repeat window (M.540-2 Annex II §4 by stream time). */
export const DUPLICATE_WINDOW_MS = 24 * 3600 * 1000;
// Engineering constant: an earlier copy counts as
// "satisfactorily received" when it ended with NNNN and at most this share
// of its characters are error symbols.
const SATISFACTORY_ERROR_SHARE = 0.04;
// 'warnings' keeps only the subjects a receiver may never reject.
const SUBJECT_WARNINGS = 'warnings';

const letters = v => (typeof v === 'string' && /^[A-Z]+$/.test(v) ? v : 'all');
function normStations(v) {
  return v === 'all' || v == null ? 'all' : letters(String(v).toUpperCase());
}
function normSubjects(v) {
  if (v === SUBJECT_WARNINGS) return SUBJECT_WARNINGS;
  return v === 'all' || v == null ? 'all' : letters(String(v).toUpperCase());
}

export function createDecoder({ rateHz = 2_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let stations = normStations(settings.stations);
  let subjects = normSubjects(settings.subjects);
  let rate = rateHz;
  let clock = 0; // stream time of the current sample
  let blockT0 = 0;
  let msPer = 1000 / rate;

  const rows = [];
  let dropped = 0;
  let messages = 0;
  let serialNo = 0;
  const counts = { duplicates: 0, notShown: 0, badHeader: 0, incomplete: 0 };
  const seen = new Map(); // B1B2B3B4 → { atMs, ok }
  let open = null; // { index, row, key }
  let dirty = true;
  let view = null;

  const ita2 = createIta2();

  function allowed(h) {
    if (h.serial === '00') return true;
    if (stations !== 'all' && !stations.includes(h.station)) return false;
    if (MANDATORY_SUBJECTS.includes(h.subject)) return true;
    if (subjects === 'all') return true;
    if (subjects === SUBJECT_WARNINGS) return false;
    return subjects.includes(h.subject);
  }

  function replaceOpen(patch) {
    if (!open) return;
    const at = rows.indexOf(open.row);
    open.row = Object.freeze({ ...open.row, ...patch });
    if (at >= 0) rows[at] = open.row;
    dirty = true;
  }

  const assembler = createMessageAssembler({
    onHeader(h) {
      const key = `${h.station}${h.subject}${h.serial}`;
      for (const [k, v] of seen) if (h.atMs - v.atMs > DUPLICATE_WINDOW_MS || v.atMs > h.atMs) seen.delete(k);
      const prior = seen.get(key);
      if (h.serial !== '00' && prior?.ok) {
        counts.duplicates += 1;
        return false;
      }
      if (!allowed(h)) {
        counts.notShown += 1;
        return false;
      }
      serialNo += 1;
      const row = Object.freeze({
        key: `n${serialNo}`, atMs: h.atMs, freqHz, station: h.station, subject: h.subject,
        serial: h.serial, text: '', errors: 0, complete: false,
      });
      rows.push(row);
      if (rows.length > MAX_ROWS) {
        rows.shift();
        dropped += 1;
      }
      messages += 1;
      open = { row, key, atMs: h.atMs };
      dirty = true;
      return true;
    },
    onBadHeader() {
      counts.badHeader += 1;
    },
    onText(text) {
      replaceOpen({ text, errors: errorsIn(text) });
    },
    onEnd({ text, complete }) {
      const errors = errorsIn(text);
      replaceOpen({ text, errors, complete });
      if (!complete) counts.incomplete += 1;
      if (open) {
        const ok = complete && errors <= SATISFACTORY_ERROR_SHARE * Math.max(1, text.length);
        const prior = seen.get(open.key);
        if (!prior?.ok) seen.set(open.key, { atMs: open.atMs, ok });
      }
      open = null;
    },
  });

  const fec = createFecB({
    onChar(code) {
      const ch = ita2.push(code);
      if (ch) assembler.push(ch, clock);
    },
    onSync() {
      ita2.reset();
    },
    onLoss() {
      assembler.lost();
    },
  });

  const fsk = createFsk100({
    rateHz: rate,
    onBit(soft, index) {
      clock = blockT0 + (index + 1) * msPer;
      fec.bit(soft < 0 ? 1 : 0);
    },
  });

  return {
    process(block, blockRate, atMs) {
      if (!block || !(block.I instanceof Float32Array) || !(block.Q instanceof Float32Array)) return;
      const r = blockRate || block.rate || rate;
      if (Math.abs(r - rate) > 0.5) {
        rate = r;
        msPer = 1000 / rate;
        fsk.setRate(rate);
        fec.reset();
        assembler.lost();
      }
      blockT0 = Number.isFinite(atMs) ? atMs : now();
      fsk.process(block.I, block.Q);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({ list: { rows: rows.slice(), dropped } });
      return view;
    },
    stats() {
      const c = fec.counts;
      return {
        messages, ...counts,
        syncs: c.syncs, signals: c.signals, mutilated: c.mutilated, fromRx: c.fromRx,
      };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      if (next.stations !== undefined) stations = normStations(next.stations);
      if (next.subjects !== undefined) subjects = normSubjects(next.subjects);
      dirty = true;
    },
    reset() {
      fsk.reset();
      fec.reset();
      assembler.reset();
      ita2.reset();
      rows.length = 0;
      dropped = 0;
      seen.clear();
      open = null;
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      seen.clear();
      open = null;
      view = null;
    },
  };
}

function errorsIn(text) {
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 95) n += 1;
  return n;
}
