// Clean-room implementation of VHF ACARS decoding, written
// from a specification built on ARINC 618 public descriptions
// and textbooks. No GPL/LGPL decoder source was consulted.
// The `acars` decoder on the `iq`
// tap at 24 kS/s: msk.js turns the channel into bits, block.js into
// parity-clean blocks with their BCS verdict, and this file into rows:
// direction, registration, flight, label, block id, text; duplicate
// blocks within 30 s shown once; ETB blocks joined by (direction, reg,
// label[, MSN prefix]) within 30 s; a block with a failed BCS is shown with
// bcsOk false, counted, never joined. At most 200 rows in
// memory.
import { createMskDemod } from './msk.js';
import { ETB, ETX, STX, createFramer } from './block.js';

export const MAX_ROWS = 200;
export const JOIN_MS = 30_000;
// Engineering limits (not protocol facts): a multi-block message
// still open after this many blocks or characters closes as incomplete, so
// a stuck or endless chain cannot grow without bound.
export const MAX_JOIN_BLOCKS = 16;
export const MAX_JOIN_CHARS = 3520;
const HEADER = 12; // mode, address 7, TAK, label 2, block id

const charOf = c => String.fromCharCode(c & 0x7f);

/** Controls dropped except CR / LF; CR LF (or a lone CR) is a line break. */
export function cleanText(codes) {
  let out = '';
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i] & 0x7f;
    if (c === 0x0d) {
      out += '\n';
      if ((codes[i + 1] & 0x7f) === 0x0a) i += 1;
    } else if (c === 0x0a) out += '\n';
    else if (c >= 0x20 && c < 0x7f) out += String.fromCharCode(c);
  }
  return out;
}

/** A parity-clean block's fields, or null when it is too short or has no STX / suffix where one belongs. */
export function parseBlock(covered) {
  if (covered.length < HEADER + 1) return null;
  const mode = charOf(covered[0]);
  const reg = Array.from(covered.subarray(1, 8), charOf).join('').replace(/^\.+/, '');
  const tak = covered[8] & 0x7f;
  const l0 = covered[9] & 0x7f;
  const l1 = covered[10] & 0x7f;
  // The `_ DEL` label is shown in words: DEL draws nothing.
  const label = l1 === 0x7f ? `${charOf(l0)}DEL` : charOf(l0) + charOf(l1);
  const id = covered[11] & 0x7f;
  const blockId = id === 0 ? '' : charOf(id);
  const after = covered[HEADER] & 0x7f;
  let raw;
  if (after === STX) raw = covered.subarray(HEADER + 1, covered.length - 1);
  else if ((after === ETX || after === ETB) && covered.length === HEADER + 1) raw = covered.subarray(0, 0);
  else return null;
  const downlink = id >= 0x30 && id <= 0x39;
  let msn = '';
  let flight = '';
  let body = raw;
  if (downlink && raw.length >= 10) {
    msn = Array.from(raw.subarray(0, 4), charOf).join('');
    flight = Array.from(raw.subarray(4, 10), charOf).join('').trimEnd();
    body = raw.subarray(10);
  }
  return { mode, reg, tak, label, blockId, downlink, msn, flight, text: cleanText(body), more: (covered[covered.length - 1] & 0x7f) === ETB };
}

export function createDecoder({ rateHz = 24_000, settings = {}, now = () => Date.now() } = {}) {
  let freqHz = settings.freqHz ?? null;
  let rate = rateHz;
  const rows = [];
  let dropped = 0;
  let messages = 0;
  let serial = 0;
  const counts = { blocks: 0, bcsFail: 0, parityFail: 0, malformed: 0, duplicates: 0, syncs: 0, incomplete: 0 };
  const recent = new Map(); // duplicate key → atMs
  const open = new Map(); // join key → message
  let dirty = true;
  let view = null;
  let clock = 0;

  function pushRow(row) {
    serial += 1;
    rows.push(Object.freeze({ key: `a${serial}`, ...row }));
    if (rows.length > MAX_ROWS) {
      rows.shift();
      dropped += 1;
    }
    messages += 1;
    dirty = true;
  }

  function rowOf(b, atMs, extra) {
    return {
      atMs, freqHz, mode: b.mode, reg: b.reg, flight: b.flight, label: b.label, blockId: b.blockId,
      text: b.text, bcsOk: b.bcsOk, blocks: 1, direction: b.downlink ? 'downlink' : 'uplink', incomplete: false, ...extra,
    };
  }

  function closeOpen(key, incomplete) {
    const m = open.get(key);
    if (!m) return;
    open.delete(key);
    if (incomplete) counts.incomplete += 1;
    pushRow(rowOf(m.first, m.firstAt, { text: m.text, blocks: m.blocks, incomplete }));
  }

  function expire(at) {
    for (const [key, m] of open) if (at - m.lastAt > JOIN_MS) closeOpen(key, true);
    for (const [key, t] of recent) if (at - t > JOIN_MS) recent.delete(key);
  }

  function onBlock({ covered, bcs, bcsOk }) {
    const atMs = clock;
    const b = parseBlock(covered);
    if (!b) {
      counts.malformed += 1;
      return;
    }
    b.bcsOk = bcsOk;
    counts.blocks += 1;
    if (!bcsOk) counts.bcsFail += 1;
    expire(atMs);
    const dir = b.downlink ? 'd' : 'u';
    const dup = `${dir}|${b.reg}|${b.label}|${b.blockId}|${bcs}`;
    if (recent.has(dup)) {
      counts.duplicates += 1;
      recent.set(dup, atMs);
      return;
    }
    recent.set(dup, atMs);
    if (!bcsOk) {
      pushRow(rowOf(b, atMs));
      return;
    }
    const key = `${dir}|${b.reg}|${b.label}${b.downlink ? `|${b.msn.slice(0, 3)}` : ''}`;
    const m = open.get(key);
    if (m && m.lastId !== b.blockId) {
      m.text = (m.text + b.text).slice(0, MAX_JOIN_CHARS);
      m.blocks += 1;
      m.lastId = b.blockId;
      m.lastAt = atMs;
      if (!b.more) closeOpen(key, false);
      else if (m.blocks >= MAX_JOIN_BLOCKS || m.text.length >= MAX_JOIN_CHARS) closeOpen(key, true);
      return;
    }
    if (m) closeOpen(key, true);
    if (!b.more) {
      pushRow(rowOf(b, atMs));
      return;
    }
    open.set(key, { first: b, firstAt: atMs, lastAt: atMs, lastId: b.blockId, text: b.text, blocks: 1 });
  }

  const framer = createFramer({ onBlock, counts });
  let demod = createMskDemod({ rateHz: rate, onBit: (bit, change) => framer.bit(bit, change) });

  return {
    process(block, blockRate, atMs) {
      if (!block || !(block.I instanceof Float32Array) || !(block.Q instanceof Float32Array)) return;
      const r = blockRate || block.rate || rate;
      if (Math.abs(r - rate) > 0.5) {
        rate = r;
        demod = createMskDemod({ rateHz: rate, onBit: (bit, change) => framer.bit(bit, change) });
        framer.reset();
      }
      const t0 = Number.isFinite(atMs) ? atMs : now();
      clock = t0 + (block.I.length * 1000) / rate;
      demod.process(block.I, block.Q);
      expire(clock);
    },
    snapshot() {
      if (!dirty) return view;
      dirty = false;
      view = Object.freeze({ list: { rows: rows.slice(), dropped } });
      return view;
    },
    stats() {
      return { messages, ...counts };
    },
    setSettings(next = {}) {
      if (next.freqHz !== undefined) freqHz = next.freqHz;
      dirty = true;
    },
    reset() {
      demod.reset();
      framer.reset();
      rows.length = 0;
      dropped = 0;
      recent.clear();
      open.clear();
      dirty = true;
    },
    dispose() {
      rows.length = 0;
      recent.clear();
      open.clear();
      view = null;
    },
  };
}

