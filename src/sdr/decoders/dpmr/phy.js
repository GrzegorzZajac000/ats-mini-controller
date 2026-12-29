// Clean-room implementation of dPMR signalling decoding, written
// from a specification built on ETSI TS 102 658 V2.6.1
// and textbooks. No GPL/LGPL decoder source was consulted.
// The frame assembler: sync search over FS1/FS2/FS3/FS4 (FS1/FS4 share
// one correlator with opposite signs), the per-frame FEC chains, and
// the 4FSK front end (discriminator + fixed-timing integrate-and-dump at
// 2 400 symbols/s). TCH voice/data blocks and appended-data user octets
// are blanked by position: bursts carry `tch: null` and
// `content: null`, never the payload bits. The spec's conventions: acquisition
// maxErrors = 2 per sync word, tracking = 6; hold through 8 missed frames,
// then drop (starting values); a CC opener is only attempted at
// a predicted superframe position and judged by the CCH CRC (the pinned
// table in codes.js names only entry 0); a UDT header arms up to 4
// appended-data frames, cancelled by the next sync word (the UAD count
// field positions are not in the spec).
import {
  FS1, FS2, FS3, FS4, LEVEL_TO_DIBIT, PREAMBLE_UNIT, SYMBOL_RATE,
  bitsToInt, hammingDistance,
} from './codes.js';
import { decodeCchField, decodeEndHalf, decodeMiField, descramble } from './fec.js';
import { isManufacturerStop, parseCch, parseEnd, parseHi, parseMi, parseSld } from './headers.js';

export const ACQ_MAX_ERRORS = 2;
export const TRACK_MAX_ERRORS = 6;
export const HOLD_FRAMES = 8;
export const BIT_MS = 1000 / (SYMBOL_RATE * 2);
const PAYLOAD_LEN = 384;
const HEADER_LEN = 48 + 264;
/** The consumed prefix of the bit buffer is trimmed past this many bits. */
const TRIM_AT = 8192;
/**
 * Bits kept behind the read point when trimming: the 72-bit preamble look
 * behind a header (hasPreamble) and a whole payload frame of margin.
 */
const LOOKBACK = 72 + PAYLOAD_LEN;
/**
 * The timing search scores the whole re-acquisition window: half a second
 * (1 200 symbols) spans a full traffic loop, so it always holds a header
 * sync. A 480-symbol (0.2 s) probe missed it on most windows, and
 * a join after an earlier call kept re-acquiring on a wrong grid.
 */
const PROBE_MAX = Math.round(SYMBOL_RATE * 0.5);
/** The fewest samples per symbol the slicer works with (it skips one at each edge). */
export const MIN_SPS = 3;

/**
 * A traffic message header carries ≥ 72 preamble bits (`0101 1111`
 * repeated); a Mode 3 beacon message has none (continuous BS
 * transmission). The FS1 frame before a preamble is traffic,
 * otherwise it is a beacon (the spec's convention; a mid-acquisition traffic
 * header without its preamble behind it misclassifies once, then the
 * beacon/superframe alternation re-locks on the next cycle).
 */
const PREAMBLE_72 = Array.from({ length: 9 }, () => PREAMBLE_UNIT).flat();
function hasPreamble(bits, at) {
  if (at < PREAMBLE_72.length) return false;
  return hammingDistance(bits.slice(at - PREAMBLE_72.length, at), PREAMBLE_72) <= 8;
}

const match = (bits, at, word, maxErrors) => {
  if (at + word.length > bits.length) return null;
  let d = 0;
  for (let i = 0; i < word.length; i++) {
    if ((bits[at + i] & 1) !== word[i]) {
      if (++d > maxErrors) return null;
    }
  }
  return d;
};

const take = (bits, at, n) => {
  if (at + n > bits.length) return null;
  return bits.slice(at, at + n);
};

/** Decode an MI/HI pair of duplicates: MI0 preferred, MI1 the diversity copy. */
function decodeDuplicate(first120, second120) {
  const a = decodeMiField(first120);
  if (a.ok) return { ...a, diversity: false };
  const b = decodeMiField(second120);
  if (b.ok) return { ...b, diversity: true };
  return { ok: false, info: [], corrected: 0 };
}

function decodeHeaderAt(bits, at, sync, maxErrors) {
  const syncErr = match(bits, at, sync, maxErrors);
  if (syncErr === null) return null;
  const first = take(bits, at + sync.length, 120);
  const cc = take(bits, at + sync.length + 120, 24);
  const second = take(bits, at + sync.length + 144, 120);
  if (!first || !cc || !second) return null;
  return { syncErr, first, cc, second };
}

function ccOf(ccBits) {
  const word = bitsToInt(ccBits);
  return { hex: word.toString(16).toUpperCase().padStart(6, '0'), word };
}

function messageBurst(kind, atMs, dec, ccBits, syncErr) {
  const mi = parseMi(dec.info);
  return {
    atMs, frame: kind, mt: mi.mt, called: mi.called, calling: mi.calling,
    mode: mi.mode, version: mi.version, format: mi.format, ep: mi.ep, pm: mi.pm,
    miDetail: mi.mi, stopped: isManufacturerStop(mi.version),
    cc: ccOf(ccBits), diversity: dec.diversity === true,
    errors: { sync: syncErr, corrected: dec.corrected },
  };
}

/**
 * @param {{ onBurst?: (burst: object) => void }} [options]
 *   `onBurst` gets every decoded (blanked) burst; `writeBits` feeds
 *   transmit-order bits, `processBlock` feeds complex samples.
 */
export function createDpmrPhy({ onBurst = null } = {}) {
  const stats = { locks: 0, drops: 0, missed: 0, headersOk: 0, headersBad: 0, cchOk: 0, cchBad: 0, ends: 0 };
  let lock = null; // { kind, missed, nextAt, expectSyscast, expectAppended }
  const stream = { bits: [], pos: 0 };

  function emit(burst) {
    onBurst?.(burst);
  }

  function dropLock() {
    if (lock !== null) {
      stats.drops++;
      lock = null;
    }
  }

  /** Attempt one payload frame at `at`. CC openers only at predicted positions. */
  function decodePayloadAt(bits, at, atMs, { predicted, maxErrors }) {
    const fs2Err = match(bits, at, FS2, predicted ? maxErrors : ACQ_MAX_ERRORS);
    let cc = null;
    let syncErr = fs2Err;
    if (fs2Err === null) {
      if (!predicted) return { tried: false };
      const word = take(bits, at, 24);
      if (!word) return { tried: false };
      cc = ccOf(word);
      syncErr = 0;
    }
    const cch = take(bits, at + 24, 72);
    const tch = take(bits, at + 96, 288);
    if (!cch || !tch) return { tried: false };
    const dec = decodeCchField(cch);
    if (!dec.ok) return { tried: true, consumed: false, syncErr };
    const c = parseCch(dec.info);
    stats.cchOk++;
    emit({
      atMs, frame: 'payload', opener: fs2Err === null ? 'CC' : 'FS2',
      fn: c.fn, idHalf: c.idHalf, mode: c.mode, version: c.version,
      format: c.format, ep: c.ep, sld: parseSld(c.sld, c.mode),
      stopped: isManufacturerStop(c.version),
      cc, tch: null,
      errors: { sync: syncErr ?? 0, corrected: dec.corrected },
    });
    return { tried: true, consumed: true, syncErr };
  }

  function scan(baseMs) {
    const bits = stream.bits;
    let at = stream.pos;
    const maxErrors = lock === null ? ACQ_MAX_ERRORS : TRACK_MAX_ERRORS;
    while (at < bits.length) {
      // Beacon lock: a SYScast frameset (264 bits) alternates
      // with the beacon message. SYC fields are not parsed: the
      // frameset is counted, never read.
      if (lock?.expectSyscast === true) {
        if (at + 264 > bits.length) break;
        lock.expectSyscast = false;
        lock.nextAt = at + 264;
        emit({ atMs: baseMs + at * BIT_MS, frame: 'syscast', parsed: false, errors: { sync: 0, corrected: 0 } });
        at += 264;
        continue;
      }
      // Armed appended-data frames (UDT chain): DI0 (120) +
      // CC (24) + DI1 (120). A sync word at the read point cancels the
      // arming. User octets are blanked: decoded for the FEC verdict
      // only, content never leaves this function.
      if ((lock?.expectAppended ?? 0) > 0) {
        const syncHere = match(bits, at, FS1, ACQ_MAX_ERRORS) !== null
          || match(bits, at, FS4, ACQ_MAX_ERRORS) !== null
          || match(bits, at, FS3, ACQ_MAX_ERRORS) !== null
          || match(bits, at, FS2, ACQ_MAX_ERRORS) !== null;
        if (!syncHere) {
          const di0 = take(bits, at, 120);
          const diCc = take(bits, at + 120, 24);
          const di1 = take(bits, at + 144, 120);
          if (!di0 || !diCc || !di1) break;
          const d0 = decodeMiField(di0);
          const d1 = decodeMiField(di1);
          lock.expectAppended--;
          lock.nextAt = at + 264;
          emit({
            atMs: baseMs + at * BIT_MS, frame: 'appended', udt: true,
            ok: d0.ok || d1.ok, content: null,
            errors: { sync: 0, corrected: (d0.corrected ?? 0) + (d1.corrected ?? 0) },
          });
          at += 264;
          continue;
        }
        lock.expectAppended = 0;
      }
      // A sync word with the frame cut off by the stream end waits for
      // more bits (rewind, break): it is not a missed frame.
      if (match(bits, at, FS1, maxErrors) !== null || match(bits, at, FS4, maxErrors) !== null || match(bits, at, FS3, maxErrors) !== null) {
        let need = 0;
        if (match(bits, at, FS1, maxErrors) !== null || match(bits, at, FS4, maxErrors) !== null) need = 48 + 264;
        else need = 24 + 72;
        if (at + need > bits.length) {
          stream.pos = at;
          break;
        }
      }
      const h1 = decodeHeaderAt(bits, at, FS1, maxErrors);
      if (h1) {
        const dec = decodeDuplicate(h1.first, h1.second);
        if (dec.ok) {
          stats.headersOk++;
          stats.locks++;
          const kind = lock?.kind === 'beacon' || !hasPreamble(bits, at) ? 'beacon' : 'message';
          lock = { kind: kind === 'beacon' ? 'beacon' : 'traffic', missed: 0, nextAt: at + HEADER_LEN, expectSyscast: kind === 'beacon' };
          emit(messageBurst(kind, baseMs + at * BIT_MS, dec, h1.cc, h1.syncErr));
          at += HEADER_LEN;
          continue;
        }
        stats.headersBad++;
      }
      const h4 = decodeHeaderAt(bits, at, FS4, maxErrors);
      if (h4) {
        const dec = decodeDuplicate(h4.first, h4.second);
        if (dec.ok) {
          stats.headersOk++;
          stats.locks++;
          lock = { kind: 'traffic', missed: 0, nextAt: at + HEADER_LEN };
          const hi = parseHi(dec.info);
          emit({
            atMs: baseMs + at * BIT_MS, frame: 'packetHeader', ht: hi.ht,
            called: hi.called, own: hi.own, mode: hi.mode, version: hi.version,
            format: hi.format, ep: hi.ep, miDetail: hi.mi,
            stopped: isManufacturerStop(hi.version),
            cc: ccOf(h4.cc), diversity: dec.diversity === true,
            errors: { sync: h4.syncErr, corrected: dec.corrected },
          });
          at += HEADER_LEN;
          continue;
        }
        stats.headersBad++;
      }
      const fs3 = match(bits, at, FS3, maxErrors);
      if (fs3 !== null) {
        const end0 = take(bits, at + 24, 72);
        if (!end0) break;
        const d0 = decodeEndHalf(descramble([...end0]).slice(0, 36));
        if (d0.ok) {
          const end = parseEnd(d0.info);
          stats.ends++;
          let length = 96;
          const end1 = take(bits, at + 96, 72);
          if (end1) {
            const d1 = decodeEndHalf(descramble([...end1]).slice(0, 36));
            if (d1.ok && d1.info.join('') === d0.info.join('')) length = 168;
          }
          emit({
            atMs: baseMs + at * BIT_MS, frame: 'end', et: end.et, arq: end.arq,
            txWait: end.txWait, stat: end.stat, errors: { sync: fs3, corrected: d0.corrected },
          });
          lock = null;
          at += length;
          continue;
        }
        stats.missed++;
      }
      // Payload frame: at a predicted superframe position (FS2 or CC
      // opener), or wherever FS2 matches while acquiring.
      const predicted = lock !== null && at === lock.nextAt;
      if (predicted && at + PAYLOAD_LEN > bits.length) {
        // The predicted frame is cut off by the stream end: wait for more.
        stream.pos = at;
        break;
      }
      if (predicted || match(bits, at, FS2, ACQ_MAX_ERRORS) !== null) {
        const r = decodePayloadAt(bits, at, baseMs + at * BIT_MS, { predicted: predicted || lock === null, maxErrors });
        if (r.consumed) {
          lock = { kind: 'traffic', missed: 0, nextAt: at + PAYLOAD_LEN };
          at += PAYLOAD_LEN;
          continue;
        }
        if (!r.tried && predicted) {
          stream.pos = at;
          break;
        }
        if (r.tried && predicted) {
          stats.cchBad++;
          if (++lock.missed > HOLD_FRAMES) dropLock();
          else lock.nextAt += PAYLOAD_LEN;
        }
      } else if (predicted) {
        // Predicted position with no sync at all: a missed frame; the grid holds.
        stats.missed++;
        if (++lock.missed > HOLD_FRAMES) dropLock();
        else lock.nextAt += PAYLOAD_LEN;
      }
      at++;
    }
    stream.pos = at;
    // Trim the consumed prefix (the buffer grew for the whole
    // session). Positions are array indices: the lock's prediction moves
    // with the cut; times are relative to bits[0], so they follow.
    if (stream.pos > TRIM_AT) {
      const cut = stream.pos - LOOKBACK;
      stream.bits = stream.bits.slice(cut);
      stream.pos -= cut;
      if (lock !== null && Number.isFinite(lock.nextAt)) lock.nextAt -= cut;
    }
  }

  return {
    /** Feed transmit-order bits; `atMs` is the time of `bits[0]`. */
    writeBits(bits, atMs = 0) {
      const baseMs = atMs - stream.bits.length * BIT_MS;
      for (const b of bits) stream.bits.push(b & 1);
      scan(baseMs);
    },
    /** Whether a lock is held now (the decoder's retry gate; stats().locks only counts). */
    locked() {
      return lock !== null;
    },
    /** Bits held in the buffer (bounded). */
    buffered() {
      return stream.bits.length;
    },
    /** Arm the appended-data reader (called by the layer on a UDT header). */
    expectAppended(count) {
      if (lock !== null) lock.expectAppended = count;
    },
    stats() {
      return { ...stats };
    },
    /**
     * Drop the buffered bits and the lock, keep the counters: bits
     * demodulated at one block rate are never joined with the next rate's.
     */
    resync() {
      stream.bits = [];
      stream.pos = 0;
      if (lock !== null) stats.drops++;
      lock = null;
    },
    reset() {
      stream.bits = [];
      stream.pos = 0;
      lock = null;
      for (const k of Object.keys(stats)) stats[k] = 0;
    },
  };
}

/**
 * A stateful 4FSK demodulator for streaming blocks: the timing offset is
 * acquired on a short window (fast lock for a stream that starts on a
 * frame), symbols are counted from the stream start, and whole symbols
 * only are emitted, so no symbol is lost or repeated at block boundaries.
 * One trailing sample is kept for discriminator continuity. `reset()`
 * drops the grid so the next window re-acquires over half a second
 * (syncs recur well within it, so a mid-transmission join
 * lands on a clean sync word, not on the channel's start-up transient);
 * the decoder uses it while the PHY holds no lock.
 */
export function createDemodulator({ rateHz = 24_000 } = {}) {
  const sps = Math.round(rateHz / SYMBOL_RATE);
  const ACQ_QUICK = sps * 60;
  // Half a second at the working rate: spans a full traffic loop, so every
  // re-acquisition window holds a sync word.
  const ACQ_RETRY = Math.round(rateHz * 0.5);
  let acqNeed = ACQ_QUICK;
  const slice = f => (f > 700 ? 3 : f > 0 ? 1 : f > -700 ? -1 : -3);
  let iBuf = [];
  let qBuf = [];
  let drop = 0; // absolute index of iBuf[0]
  let offset = null;
  let symbolsOut = 0;
  function freqAt(a) {
    const i = a - drop;
    const dot = iBuf[i] * iBuf[i - 1] + qBuf[i] * qBuf[i - 1];
    const cross = qBuf[i] * iBuf[i - 1] - qBuf[i - 1] * iBuf[i];
    return (Math.atan2(cross, dot) / (2 * Math.PI)) * rateHz;
  }
  return {
    write(nI, nQ) {
      for (let i = 0; i < nI.length; i++) {
        iBuf.push(nI[i]);
        qBuf.push(nQ[i]);
      }
      if (offset === null && iBuf.length >= acqNeed) {
        offset = demodulate(Float32Array.from(iBuf), Float32Array.from(qBuf), { rateHz }).offset;
      }
      if (offset === null) return [];
      const bits = [];
      for (;;) {
        const first = offset + symbolsOut * sps;
        const last = first + sps;
        if (drop + iBuf.length < last) break;
        let sum = 0;
        for (let a = first + 1; a < last - 1; a++) sum += freqAt(a);
        const level = slice(sum / (sps - 2));
        bits.push(...LEVEL_TO_DIBIT[level]);
        symbolsOut++;
      }
      // Trim consumed samples, keeping one for the discriminator.
      const keepFrom = Math.max(0, offset + symbolsOut * sps - 1 - drop);
      if (keepFrom > sps) {
        iBuf = iBuf.slice(keepFrom);
        qBuf = qBuf.slice(keepFrom);
        drop += keepFrom;
      }
      return bits;
    },
    reset() {
      iBuf = [];
      qBuf = [];
      drop = 0;
      offset = null;
      symbolsOut = 0;
      acqNeed = ACQ_RETRY;
    },
  };
}

/**
 * Demodulate complex 4FSK samples to transmit-order bits
 * (2 400 symbols/s, ±1 050/±350 Hz). Fixed-timing integrate-and-dump with a
 * preamble-time offset search (the spec's convention, starting values).
 * @returns {{ bits: number[], offset: number }}
 */
export function demodulate(I, Q, { rateHz = 24_000 } = {}) {
  const sps = Math.round(rateHz / SYMBOL_RATE);
  const n = Math.min(I.length, Q.length);
  const freq = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const dot = I[i] * I[i - 1] + Q[i] * Q[i - 1];
    const cross = Q[i] * I[i - 1] - I[i] * Q[i - 1];
    freq[i] = (Math.atan2(cross, dot) / (2 * Math.PI)) * rateHz;
  }
  const slice = f => (f > 700 ? 3 : f > 0 ? 1 : f > -700 ? -1 : -3);
  const symbolsAt = offset => {
    const syms = [];
    for (let k = offset; k + sps <= n; k += sps) {
      let sum = 0;
      let count = 0;
      for (let i = k + 1; i < k + sps - 1; i++) {
        sum += freq[i];
        count++;
      }
      syms.push(slice(sum / Math.max(1, count)));
    }
    return syms;
  };
  // Timing search: the offset with the most FS1/FS4-like 48-bit windows.
  const bitsOfSyms = syms => syms.flatMap(s => LEVEL_TO_DIBIT[s]);
  let best = { offset: 0, score: -1 };
  const probe = Math.min(PROBE_MAX, Math.floor((n - sps) / sps));
  for (let offset = 0; offset < sps; offset++) {
    const syms = symbolsAt(offset).slice(0, probe);
    if (syms.length < 24) continue;
    const bits = bitsOfSyms(syms);
    let score = 0;
    for (let at = 0; at + 48 <= bits.length; at += 2) {
      const e = Math.min(hammingDistance(bits.slice(at, at + 48), FS1), hammingDistance(bits.slice(at, at + 48), FS4));
      if (e <= 6) score += 6 - e;
    }
    if (score > best.score) best = { offset, score };
  }
  return { bits: bitsOfSyms(symbolsAt(best.offset)), offset: best.offset };
}
