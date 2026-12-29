// Ported from dbdexter-dev/meteor_decode (MIT licence) decode.c, decode.h @e7ca456.
// Copyright © 2021 dbdexter-dev
// Modified by Grzegorz Zając for ATS Mini Controller (2026): rewritten in JavaScript as factories over pushed soft values instead of a read callback and statics; the port's Viterbi and Reed–Solomon (ecc/viterbi.*, ecc/rs.*, not used) are replaced by the app's fec/viterbi.js (one window a CADU with a decoded margin either side, the port's carried-over Viterbi state dropped) and fec/ccsds.js; the plain and the differentially decoded streams are both searched while unlocked; a weak best correlation is skipped without decoding; the 80k deinterleaver is not built (cut); the packet → channel dispatch (main.c's, not ported) is own, as are createDecoder (L1's demodulator in front, E2's pass table behind, the `auto` mode, the D38 snapshot) and the statistics.
//
// The `meteor` decoder. The frame
// decoder takes the demodulator's soft pairs: correlator (the coded ASM over
// eight QPSK ambiguities) → Viterbi (K = 7, 0x79 / 0x5B) → derandomise →
// RS(255,223) ×4 in the dual basis → VCDU → packets → MCUs → one plane per
// image APID, handed over as row deltas. It runs in a Worker only.

import { createViterbi } from '../fec/viterbi.js';
import { createCcsdsRs } from '../fec/ccsds.js';
import { CORR_THR, SYNCWORD, createCorrelator } from './correlator.js';
import { createDiffDecoder } from './diffcode.js';
import { ASM_BYTES, descramble } from './descramble.js';
import { CADU_BYTES } from './vcdu.js';
import { createMpduParser, mpduApid, mpduLen, mpduSeq } from './mpdu.js';
import { avhrrDecode, MCU_PER_MPDU } from './packet.js';
import { LINE_WIDTH, createChannel } from './channel.js';
import { MODES, createMeteorDemod, createSoftRing } from './demod.js';
import { PASS_COLUMNS, createPassTable, restatePasses } from './passes.js';

/** The image APIDs that become planes `apid64` … `apid69` (unverified). */
export const IMAGE_APIDS = Object.freeze([64, 65, 66, 67, 68, 69]);
export const IMAGE_WIDTH = LINE_WIDTH;

const CADU_SOFT = CADU_BYTES * 8 * 2; // rate 1/2: two soft values a bit
const PRE = 96; // own: soft values of the CADU before decoded too, so the Viterbi has merged at the ASM
const POST = 96; // own: and after, so the traceback is settled at the CADU's end
const WINDOW = PRE + CADU_SOFT + POST;
/** Own: below this many matching bits of 64 a search's best is noise; nothing is decoded there. */
export const SEARCH_MIN = 48;
const CAPACITY = 4 * CADU_SOFT;
/** The planes of a run stop at 32 MiB (the transport's cap, kept here too). */
const PLANE_CAP_BYTES = 32 * 1024 * 1024;
const MPDU_TIME_BYTES = 8;
const AVHRR_AT = 6 + MPDU_TIME_BYTES; // the MCU segment, from the packet's first byte

const ASM = [SYNCWORD >>> 24, (SYNCWORD >>> 16) & 0xff, (SYNCWORD >>> 8) & 0xff, SYNCWORD & 0xff];

/**
 * Soft pairs in, planes out.
 * @returns {{ push(soft: Int8Array, n?: number): void, takeRows(): object[], channels(): object[],
 *   stats(): object, session(): { ok: number, bad: number, streak: number }, resync(): void, reset(): void, readonly truncated: boolean }}
 * `streak`: RS-good CADUs in a row.
 */
export function createFrameDecoder({ capBytes = PLANE_CAP_BYTES } = {}) {
  const viterbi = createViterbi({ k: 7, polys: [0x79, 0x5b] });
  const rs = createCcsdsRs({ interleave: 4, dualBasis: true });
  const corr = createCorrelator();
  const diff = createDiffDecoder();
  const parser = createMpduParser();
  const raw = new Int8Array(CAPACITY);
  const dif = new Int8Array(CAPACITY);
  const win = new Int8Array(WINDOW);
  const cadu = new Uint8Array(CADU_BYTES);
  const strip = new Uint8Array(MCU_PER_MPDU * 64);
  const maxLines = Math.max(1, Math.floor(capBytes / (LINE_WIDTH * 8)));
  let channels = new Map();
  let end = 0; // values held
  let difEnd = 0; // `dif` is the differential decode of `raw` up to here (computed only when wanted)
  let pos = 0; // where the next CADU is looked for
  let hyp = 0;
  let useDiff = false;
  let good = false; // the last CADU was RS-good
  let truncated = false;
  const totals = { framesOk: 0, framesBad: 0, rsFixed: 0, rsFail: 0, packets: 0, mcus: 0, decodeFailed: 0, cycleSlips: 0 };
  let lostBefore = 0; // lost strips of channels dropped by a reset
  let session = { ok: 0, bad: 0, streak: 0 };

  function linesTotal() {
    let n = 0;
    for (const ch of channels.values()) n += ch.lines;
    return n;
  }

  function onPacket(p) {
    totals.packets += 1;
    const apid = mpduApid(p);
    if (!IMAGE_APIDS.includes(apid)) return;
    let ch = channels.get(apid);
    if (!ch) {
      ch = createChannel(apid, { maxLines });
      channels.set(apid, ch);
    }
    if ((linesTotal() + 8) * LINE_WIDTH > capBytes) {
      truncated = true;
      return;
    }
    const segment = Math.min(mpduLen(p) - MPDU_TIME_BYTES, p.length - AVHRR_AT);
    const ok = segment > 6 && avhrrDecode(strip, p, AVHRR_AT, segment) === 0;
    if (ok) totals.mcus += MCU_PER_MPDU;
    else totals.decodeFailed += 1;
    ch.appendStrip(ok ? strip : null, p[AVHRR_AT], mpduSeq(p));
    if (ch.truncated) truncated = true;
  }

  function onVcdu() {
    for (let step = 0; step < 2 * 882; step++) {
      const r = parser.reconstruct(cadu, ASM_BYTES);
      if (r === 'parsed') onPacket(parser.packet);
      else if (r === 'proceed') return;
    }
  }

  /** Decodes the CADU whose coded ASM starts at `start` of `stream`; true when RS-good. */
  function decodeAt(stream, start, h) {
    const from = start - PRE;
    const lead = from < 0 ? (1 - from) & ~1 : 0; // even, so the pairs stay as `start` has them
    if (lead) win.fill(0, 0, lead);
    corr.derotate(stream, from + lead, WINDOW - lead, h, win, lead);
    const bits = viterbi.decode(win, null, { terminated: false });
    const first = PRE / 2;
    for (let i = 0; i < CADU_BYTES; i++) {
      let byte = 0;
      const b = first + 8 * i;
      for (let k = 0; k < 8; k++) byte = (byte << 1) | bits[b + k];
      cadu[i] = byte;
    }
    descramble(cadu);
    const r = rs.decodeBlock(cadu.subarray(ASM_BYTES));
    if (!r.ok) {
      totals.framesBad += 1;
      session.bad += 1;
      session.streak = 0;
      for (const w of r.words) if (!w.ok) totals.rsFail += 1;
      parser.reset();
      return false;
    }
    totals.framesOk += 1;
    session.ok += 1;
    session.streak += 1;
    totals.rsFixed += r.corrected;
    onVcdu();
    return true;
  }

  function pump() {
    for (;;) {
      const avail = end - pos;
      if (avail < CADU_SOFT + POST + 64) return;
      if (useDiff) ensureDiff();
      const stream = useDiff ? dif : raw;
      const a = corr.at(stream, pos);
      let start = pos;
      let h = a.hypothesis;
      let c = a.corr;
      let d = useDiff;
      if (!(c > CORR_THR)) {
        if (avail < 2 * CADU_SOFT + POST + 64) return; // a whole CADU span to search in
        const br = corr.search(raw, pos, pos + CADU_SOFT - 1);
        if (!good) ensureDiff();
        const bd = good ? null : corr.search(dif, pos, pos + CADU_SOFT - 1);
        const b = bd && bd.corr > br.corr ? bd : br;
        d = b === bd;
        start = b.offset;
        h = b.hypothesis;
        c = b.corr;
      }
      if (good && (start !== pos || h !== hyp || d !== useDiff)) totals.cycleSlips += 1;
      if (c >= SEARCH_MIN) {
        const ok = decodeAt(d ? dif : raw, start, h);
        if (ok) {
          hyp = h;
          useDiff = d;
        }
        good = ok;
      } else {
        good = false;
        session.streak = 0;
        parser.reset();
      }
      pos = start + CADU_SOFT;
    }
  }

  /** Makes `dif` valid from PRE values before `pos` to the last whole pair held. */
  function ensureDiff() {
    const from = Math.max(0, pos - PRE) & ~1;
    if (difEnd < from) {
      diff.reset();
      difEnd = from;
    }
    const n = (end - difEnd) & ~1;
    if (n > 0) {
      diff.decode(raw, difEnd, n, dif, difEnd);
      difEnd += n;
    }
  }

  /** Keeps PRE values before `pos` (an even count moved, so pairs stay aligned), moves them to the front. */
  function compact() {
    const keep = Math.max(0, pos - PRE) & ~1;
    if (keep === 0) return;
    raw.copyWithin(0, keep, end);
    dif.copyWithin(0, keep, Math.max(keep, difEnd));
    end -= keep;
    pos -= keep;
    difEnd = Math.max(0, difEnd - keep);
  }

  function push(soft, n = soft.length) {
    let at = 0;
    while (at < n) {
      if (end === CAPACITY) compact();
      const k = Math.min(n - at, CAPACITY - end);
      raw.set(soft.subarray(at, at + k), end);
      end += k;
      at += k;
      pump();
    }
  }

  function resync() {
    end = 0;
    pos = 0;
    difEnd = 0;
    good = false;
    useDiff = false;
    hyp = 0;
    diff.reset();
    parser.reset();
    session = { ok: 0, bad: 0, streak: 0 };
  }

  return {
    push,
    takeRows() {
      const out = [];
      for (const apid of [...channels.keys()].sort((x, y) => x - y)) out.push(...channels.get(apid).takeRows());
      return out;
    },
    channels() {
      return [...channels.values()].sort((x, y) => x.apid - y.apid).map(ch => ({ apid: ch.apid, plane: ch.plane, lines: ch.lines }));
    },
    stats() {
      let lost = lostBefore + totals.decodeFailed;
      for (const ch of channels.values()) lost += ch.lostStrips;
      return { framesOk: totals.framesOk, framesBad: totals.framesBad, rsFixed: totals.rsFixed, rsFail: totals.rsFail, packets: totals.packets, mcus: totals.mcus, lostPackets: lost, cycleSlips: totals.cycleSlips };
    },
    session: () => session,
    get truncated() {
      return truncated;
    },
    resync,
    reset() {
      resync();
      for (const ch of channels.values()) lostBefore += ch.lostStrips;
      channels = new Map();
      truncated = false;
    },
  };
}

const AUTO_ORDER = Object.freeze(['qpsk72', 'oqpsk72']); // the mode setting's order (no satellite status fact yet)
/** Own: an `auto` mode is given this much stream time to lock before the next is tried. */
export const AUTO_DWELL_MS = 2_500;
/** Own: `auto` counts the correlator as locked after this many RS-good CADUs in a row (about 0.45 s). */
export const AUTO_LOCK_CADUS = 4;
/** Own: after this long without an RS-good CADU, `auto` tries the modes again. */
export const AUTO_RELOCK_MS = 10_000;
/** Own: status `lost` after this long without an RS-good CADU. */
export const LOST_MS = 2_000;

const modeSetting = v => (v === 'qpsk72' || v === 'oqpsk72' ? v : 'auto');
const EMPTY = Object.freeze([]);

/**
 * The Worker's decoder: blocks of { I, Q } at the DecoderChannel's
 * rate with their stream time; settings { mode, freqHz, receiverGrid, tle }.
 */
export function createDecoder({ rateHz, settings = {}, now = () => Date.now() } = {}) {
  let rate = rateHz;
  let mode = modeSetting(settings.mode);
  let active = mode === 'auto' ? AUTO_ORDER[0] : mode;
  let receiverGrid = settings.receiverGrid ?? null;
  let tleText = settings.tle ?? null;
  const ring = createSoftRing();
  const scratch = new Int8Array(16_384);
  let demod = createMeteorDemod({ rateHz: rate, mode: active, ring });
  const fd = createFrameDecoder();
  let streamMs = null;
  let modeMs = 0; // stream time in the current mode
  let lastGoodMs = null; // stream ms of the last RS-good CADU
  let seenOk = 0;
  let autoLocked = false;
  let lockLostBefore = 0;

  // Pass table state.
  let passDirty = true;
  let passRows = EMPTY;
  let passTle = null;
  let passUntil = null;
  let receiver = null;
  let receiverKey;

  let view = null;
  let viewParts = [];

  function switchMode(next) {
    lockLostBefore += demod.state().lockLost;
    active = next;
    demod.setMode(MODES[active]);
    ring.reset();
    fd.resync();
    modeMs = 0;
    lastGoodMs = null;
    autoLocked = false;
  }

  function drain(nowMs, durMs) {
    let n;
    while ((n = ring.read(scratch)) > 0) fd.push(scratch, n);
    const ok = fd.stats().framesOk;
    if (ok > seenOk) {
      seenOk = ok;
      lastGoodMs = nowMs;
    }
    modeMs += durMs;
    if (mode !== 'auto') return;
    if (fd.session().streak >= AUTO_LOCK_CADUS) autoLocked = true;
    const quiet = autoLocked ? nowMs - lastGoodMs > AUTO_RELOCK_MS : modeMs > AUTO_DWELL_MS;
    if (quiet) switchMode(AUTO_ORDER[(AUTO_ORDER.indexOf(active) + 1) % AUTO_ORDER.length]);
  }

  function passes(nowMs) {
    if (passDirty || (passUntil !== null && nowMs > passUntil)) {
      const t = createPassTable({ tleText, receiverGrid, nowMs });
      passRows = Object.freeze(t.rows);
      passTle = t.tle ? Object.freeze({ ...t.tle }) : null;
      passUntil = t.untilMs;
      passDirty = false;
      return;
    }
    const next = restatePasses(passRows, nowMs);
    if (next.length !== passRows.length || next.some((r, i) => r !== passRows[i])) passRows = Object.freeze(next);
  }

  function status(nowMs) {
    const s = fd.session();
    if (s.ok === 0 || lastGoodMs === null) return s.ok > 0 ? 'lost' : 'searching';
    if (nowMs - lastGoodMs > LOST_MS) return 'lost';
    return fd.stats().mcus > 0 && fd.channels().length > 0 ? 'decoding' : 'locked';
  }

  return {
    process(block, blockRate, atMs) {
      if (blockRate && blockRate !== rate) {
        rate = blockRate;
        lockLostBefore += demod.state().lockLost;
        demod = createMeteorDemod({ rateHz: rate, mode: MODES[active], ring });
        ring.reset();
        fd.resync();
      }
      const n = block.I.length;
      demod.process(block.I, block.Q, n);
      const durMs = (n * 1000) / rate;
      streamMs = (Number.isFinite(atMs) ? atMs : (streamMs ?? now())) + durMs;
      drain(streamMs, durMs);
    },
    takeRows() {
      return fd.takeRows();
    },
    snapshot() {
      const nowMs = streamMs ?? now();
      passes(nowMs);
      if (receiverKey !== receiverGrid) {
        receiverKey = receiverGrid;
        receiver = receiverGrid ? Object.freeze({ grid: receiverGrid }) : null;
      }
      const st = demod.state();
      const freq = Math.round(st.freqOffsetHz / 10) * 10;
      const s = fd.session();
      const chans = fd.channels();
      const satellite = passRows.find(r => r.cells.state === 'now')?.cells.satellite;
      const stat = status(nowMs);
      const parts = [stat, active, freq, s.ok, s.bad, chans.map(c => `${c.apid}:${c.lines}`).join(','), fd.truncated, satellite, passRows, passTle, receiver];
      if (view && parts.every((p, i) => p === viewParts[i])) return view;
      viewParts = parts;
      const lrpt = { status: stat, mode: active, freqOffsetHz: freq, framesOk: s.ok, framesBad: s.bad, channels: Object.freeze(chans.map(c => Object.freeze(c))), truncated: fd.truncated };
      if (satellite) lrpt.satellite = satellite;
      view = Object.freeze({
        table: Object.freeze({ columns: PASS_COLUMNS, rows: passRows }),
        lrpt: Object.freeze(lrpt),
        receiver,
        tle: passTle,
      });
      return view;
    },
    stats() {
      const f = fd.stats();
      return { messages: f.framesOk, ...f, lockLost: lockLostBefore + demod.state().lockLost, mode: active };
    },
    setSettings(next = {}) {
      if ('receiverGrid' in next) {
        receiverGrid = next.receiverGrid ?? null;
        passDirty = true;
      }
      if ('tle' in next) {
        tleText = next.tle ?? null;
        passDirty = true;
      }
      if ('mode' in next && modeSetting(next.mode) !== mode) {
        mode = modeSetting(next.mode);
        const want = mode === 'auto' ? AUTO_ORDER[0] : mode;
        switchMode(want);
      }
    },
    reset() {
      lockLostBefore += demod.state().lockLost;
      demod.reset();
      ring.reset();
      fd.reset();
      seenOk = fd.stats().framesOk;
      modeMs = 0;
      lastGoodMs = null;
      autoLocked = false;
      passDirty = true;
    },
    dispose() {
      ring.reset();
    },
  };
}
