// App code (not a port).
// The FT8 decoder on a USB VFO's audio:
// an adapter round the ATS decoder src/decoders/ft8/decode.js
// (decodeFt8, a port of ft8_lib, MIT; imported unchanged). It runs in the
// Worker (worker.js). The 48 kHz audio is low-passed and decimated to
// 12 kS/s (FIRFilter.lowPass from src/sdr/dsp/filters.js), and every
// output sample is placed by its stream time in its UTC 15 s slot, so
// the slots align to UTC whatever the block sizes and a gap in the stream
// stays a gap. A slot is decoded FT8_DUE_MS after it ends; a slot that is
// still waiting for its decode when the next one ends is skipped and
// counted (`stats().skipped`, the card's drops). A slot the stream covered
// for less than FT8_MIN_COVER is not decoded (a run started
// mid-slot). Rows: list (the message), table (time, score, Δt, audio Hz,
// message) and spots for CQ calls with a grid.
import { decodeFt8 } from '../../../decoders/ft8/decode.js';
import { createHashBook } from '../../../decoders/ft8/message.js';
import { createFtxStations } from '../ftx/stations.js';
import { FIRFilter } from '../../dsp/filters.js';

export const FT8_SLOT_MS = 15_000;
export const FT8_RATE_HZ = 12_000;
export const FT8_SLOT_SAMPLES = (FT8_SLOT_MS / 1000) * FT8_RATE_HZ;
export const FT8_DUE_MS = 500;
export const FT8_MIN_COVER = 0.8;
/** WSJT-X's Δt is the start's offset from 0.5 s into the slot. */
export const FT8_NOMINAL_START_S = 0.5;
/** Block times closer than this to where the stream had got are jitter, not a jump. */
export const FT8_REANCHOR_MS = 200;
const REANCHOR_SAMPLES = (FT8_REANCHOR_MS / 1000) * FT8_RATE_HZ;
const MAX_ROWS = 500;
const MAX_SPOTS = 200;
const FILTER_TAPS = 64;
const CUTOFF_HZ = 4_000;

const COLUMNS = Object.freeze([
  Object.freeze({ key: 'time', labelKey: 'SdrDecoderFt8.columns.time', kind: 'time', ch: 8 }),
  Object.freeze({ key: 'score', labelKey: 'SdrDecoderFt8.columns.score', kind: 'num', ch: 4 }),
  Object.freeze({ key: 'dt', labelKey: 'SdrDecoderFt8.columns.dt', kind: 'num', ch: 4 }),
  Object.freeze({ key: 'audioHz', labelKey: 'SdrDecoderFt8.columns.audioHz', kind: 'audioHz', ch: 7 }),
  Object.freeze({ key: 'message', labelKey: 'SdrDecoderFt8.columns.message', kind: 'text' }),
]);

// "CQ [DX|POTA|NA|123] CALL GRID": a CQ with a 4-character grid (not RR73).
const CQ_RE = /^CQ (?:(?:[A-Z]{1,4}|\d{3}) )?([A-Z0-9]*\d[A-Z0-9]*(?:\/[A-Z0-9]+)?) ([A-R]{2}\d{2})$/;

/** A CQ message's caller and grid, or null. */
export function ft8Cq(text) {
  const m = CQ_RE.exec(text);
  if (!m || m[2] === 'RR73') return null;
  return { call: m[1], grid: m[2] };
}

export function createDecoder({ rateHz, settings = {}, now = () => Date.now(), decode = decodeFt8 } = {}) {
  let freqHz = Number.isFinite(settings.freqHz) ? settings.freqHz : null;
  let rate = 0;
  let factor = 1;
  let filter = null;
  let phase = 0;
  let nextAbs = null;
  /** @type {{ index: number, buf: Float32Array, written: number } | null} */
  let cur = null;
  let pending = null;
  const spare = [];
  const rows = [];
  const tableRows = [];
  const spots = [];
  /** The table row key each spot came from (parallel to spots). */
  const spotKeys = [];
  const stations = createFtxStations();
  /** The calls heard in full: they name the hashed ones in later slots. */
  const hashes = createHashBook();
  let dropped = 0;
  let messages = 0;
  let skipped = 0;
  let dirty = false;
  let view = null;

  function configure(r) {
    rate = r;
    factor = Math.max(1, Math.round(r / FT8_RATE_HZ));
    filter = FIRFilter.lowPass(r, CUTOFF_HZ, FILTER_TAPS);
    phase = 0;
    nextAbs = null;
  }
  configure(rateHz);

  const buffer = () => {
    const buf = spare.pop() ?? new Float32Array(FT8_SLOT_SAMPLES);
    buf.fill(0);
    return buf;
  };

  function roll(index) {
    if (cur && cur.written >= FT8_MIN_COVER * FT8_SLOT_SAMPLES) {
      if (pending) {
        skipped += 1;
        dirty = true;
        spare.push(pending.buf);
      }
      pending = cur;
    } else if (cur) {
      spare.push(cur.buf);
    }
    cur = { index, buf: buffer(), written: 0 };
  }

  function addDecodes(slot, results) {
    const slotMs = slot.index * FT8_SLOT_MS;
    let n = 0;
    for (const r of results) {
      // A message type this decoder cannot read is not a message on the card.
      if (r.type === 'unsupported') continue;
      n += 1;
      stations.note(r.text, slotMs);
      messages += 1;
      const audioHz = Math.round(r.freqHz);
      const key = `ft${slot.index}-${n}`;
      const hz = freqHz === null ? null : freqHz + audioHz;
      rows.push(Object.freeze({ key, atMs: slotMs, freqHz: hz, text: r.text }));
      tableRows.push(Object.freeze({
        key,
        cells: Object.freeze({
          time: slotMs,
          score: Math.round(r.score * 10) / 10,
          dt: Math.round((r.dtSec - FT8_NOMINAL_START_S) * 10) / 10,
          audioHz,
          message: r.text,
        }),
      }));
      if (rows.length > MAX_ROWS) {
        rows.shift();
        tableRows.shift();
        dropped += 1;
      }
      const cq = ft8Cq(r.text);
      if (cq && hz !== null) {
        spots.push(Object.freeze({ call: cq.call, freqHz: hz, mode: 'FT8', atMs: slotMs, grid: cq.grid }));
        spotKeys.push(key);
        if (spots.length > MAX_SPOTS) {
          spots.shift();
          spotKeys.shift();
        }
      }
    }
    if (n > 0) dirty = true;
  }

  function decodePending() {
    const slot = pending;
    pending = null;
    const results = decode(slot.buf, FT8_RATE_HZ, { hashes });
    spare.push(slot.buf);
    addDecodes(slot, results);
  }

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) configure(blockRate);
      const t0 = Number.isFinite(atMs) ? atMs : now();
      // The block's first output sample as an absolute 12 kS/s index on the
      // epoch. The stream runs on contiguously while its block times agree
      // within FT8_REANCHOR_MS (blocks arrive in bursts, so their stamps
      // jitter); further off (a gap, a seek, slow clock drift) it
      // re-anchors on the block's time, and a gap stays a gap.
      const anchor = Math.round(((t0 + ((factor - 1 - phase) * 1000) / rate) * FT8_RATE_HZ) / 1000);
      let abs = nextAbs !== null && Math.abs(anchor - nextAbs) <= REANCHOR_SAMPLES ? nextAbs : anchor;
      for (let i = 0; i < block.length; i++) {
        filter.push(block[i]);
        if (++phase < factor) continue;
        phase = 0;
        const index = Math.floor(abs / FT8_SLOT_SAMPLES);
        if (!cur || cur.index !== index) roll(index);
        cur.buf[abs - index * FT8_SLOT_SAMPLES] = filter.compute();
        cur.written += 1;
        abs += 1;
      }
      nextAbs = abs;
      const endMs = t0 + (block.length * 1000) / rate;
      if (pending && endMs >= (pending.index + 1) * FT8_SLOT_MS + FT8_DUE_MS) decodePending();
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      // A table row that made a spot names it by its index in THIS
      // view's spots (worked out here: the spot list drops its oldest).
      const spotAt = new Map(spotKeys.map((k, i) => [k, i]));
      const table = tableRows.map(row => (spotAt.has(row.key) ? Object.freeze({ ...row, spotIndex: spotAt.get(row.key) }) : row));
      view = Object.freeze({
        list: Object.freeze({ rows: Object.freeze(rows.slice()), dropped }),
        table: Object.freeze({ columns: COLUMNS, rows: Object.freeze(table) }),
        spots: Object.freeze(spots.slice()),
        map: stations.view(),
      });
      return view;
    },
    stats() {
      return { messages, skipped };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = Number.isFinite(next.freqHz) ? next.freqHz : null;
    },
    reset() {
      // A seek or a new station: the slot buffers go, so nothing decodes across the jump.
      if (cur) spare.push(cur.buf);
      if (pending) spare.push(pending.buf);
      cur = null;
      pending = null;
      nextAbs = null;
      configure(rate);
      rows.length = 0;
      tableRows.length = 0;
      spots.length = 0;
      spotKeys.length = 0;
      stations.clear();
      hashes.clear();
      dropped = 0;
      dirty = true;
    },
    dispose() {
      cur = null;
      pending = null;
      spare.length = 0;
      rows.length = 0;
      tableRows.length = 0;
      spots.length = 0;
      spotKeys.length = 0;
      view = null;
    },
  };
}
