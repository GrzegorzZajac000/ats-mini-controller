// Clean-room implementation of D-STAR signalling decoding, written
// from a specification built on JARL D-STAR System
// and textbooks. No GPL/LGPL decoder source was consulted.
// The frame assembler: bit-sync/frame-sync search, the 660-bit
// header FEC chain, the 96-bit (20 ms) frame grid with the every-21st sync
// frames and the 48-bit terminator, and the GMSK front end (discriminator +
// fixed-timing integrate-and-dump at 4 800 bit/s). Voice frames and the
// modulation-type sync word are blanked by position: bursts
// carry `voice: null`, never the payload bits. The spec's conventions: acquisition
// maxErrors = 2, tracking = 5; one P_FCS-valid header confirms the lock
// (stronger than the specification's second-hit rule); a terminator needs one consumed
// frame; the scrambler spans the header, every voice field and every user
// data field except the sync-substituted words and the terminator.
import {
  BIT_RATE, CALL_TIMEOUT_MS, CODED_BITS, DATA_BITS, FRAME_BITS, FRAME_SYNC, MSEQ, SYNC_FRAME_EVERY,
  SYNC_SIGNAL_BITS, TERMINATOR_BITS, TERMINATOR_TAIL, VOICE_BITS, matchAt,
} from './codes.js';
import { decodeHeaderBlock, scramble } from './fec.js';
import { isVoiceHeader, parseHeader } from './header.js';

export const ACQ_MAX_ERRORS = 2;
export const TRACK_MAX_ERRORS = 5;
/** Sync-frame verdict: at most this many errors across the two M-sequences. */
export const SYNC_MAX_ERRORS = 3;
/** Terminator verdict: at most this many errors in the 15 + 1 tail. */
export const TERM_MAX_ERRORS = 2;
/** One bit lasts this long (ms) at 4 800 bit/s. */
export const BIT_MS = 1000 / BIT_RATE;
/** A packet needs one consumed frame before its terminator counts. */
const MIN_FRAMES_BEFORE_END = 1;
/**
 * A sync frame with more than TRACK_MAX_ERRORS errors is lost; this
 * many lost in a row drop the lock (the grid is riding noise). The call row
 * then ends by the CALL_TIMEOUT_MS rule, counted from the last good frame.
 */
export const SYNC_LOSSES_TO_DROP = 2;
/** The consumed prefix of the bit buffer is trimmed past this many bits. */
const TRIM_AT = 8192;
/** Bits kept behind the read point when trimming: the longest block read. */
const LOOKBACK = FRAME_SYNC.length + CODED_BITS;
/** The fewest samples per bit the integrate-and-dump works with. */
export const MIN_SPS = 2;

const take = (bits, at, n) => {
  if (at + n > bits.length) return null;
  return bits.slice(at, at + n);
};

/** True at the positions that carry sync instead of user data. */
export function isSyncPosition(frameIndex) {
  return frameIndex % SYNC_FRAME_EVERY === 0;
}

/** The three slow-data bytes of a descrambled 96-bit frame (first data bit = MSB). */
export function dataBytesOf(frame96) {
  const out = [0, 0, 0];
  for (let i = 0; i < DATA_BITS; i++) {
    if ((frame96[VOICE_BITS + i] & 1) === 1) out[i >>> 3] |= 0x80 >>> (i & 7);
  }
  return out;
}

/**
 * @param {{ onBurst?: (burst: object) => void }} [options]
 *   `onBurst` gets every decoded (blanked) burst; `writeBits` feeds
 *   transmit-order channel bits, `processBlock` feeds complex samples.
 */
export function createDstarPhy({ onBurst = null } = {}) {
  const stats = {
    locks: 0, drops: 0, missed: 0, headersOk: 0, headersBad: 0,
    frames: 0, slowData: 0, syncOk: 0, syncBad: 0, ends: 0, timeouts: 0, replaced: 0, dataHeaders: 0,
  };
  let lock = null; // { frameIndex, scramblerOffset, syncLosses }
  // The open call, apart from the lock: the lock may drop on noise while
  // the call row waits for its timeout (1 s without frames).
  let call = null; // { lastMs, frames }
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

  // `frame` is 'timeout' (1 s without frames) or 'replaced' (a new voice
  // header arrived first): counted apart.
  function closeCall(frame) {
    if (call === null) return;
    if (frame === 'replaced') stats.replaced++;
    else stats.timeouts++;
    emit({ atMs: call.lastMs, frame, frames: call.frames });
    call = null;
  }

  function scan(baseMs) {
    const bits = stream.bits;
    let at = stream.pos;
    while (at < bits.length) {
      if (lock === null) {
        const syncErr = matchAt(bits, at, FRAME_SYNC, ACQ_MAX_ERRORS);
        if (syncErr === null) {
          at++;
          continue;
        }
        const block = take(bits, at + FRAME_SYNC.length, CODED_BITS);
        if (!block) break; // cut off: wait for more bits
        const dec = decodeHeaderBlock(block);
        if (!dec.ok) {
          stats.headersBad++;
          at++;
          continue;
        }
        stats.headersOk++;
        const parsed = parseHeader(dec.header);
        if (parsed.data) {
          // A data-packet header (DD scope): counted, never parsed.
          stats.dataHeaders++;
          emit({ atMs: baseMs + at * BIT_MS, frame: 'dataHeader', header: parsed, errors: { sync: syncErr, corrected: dec.corrected } });
          at += FRAME_SYNC.length + CODED_BITS;
          continue;
        }
        if (!isVoiceHeader(parsed)) {
          stats.headersBad++;
          at++;
          continue;
        }
        stats.locks++;
        // A new header while the last call still waits for its timeout:
        // that call ended without a terminator, replaced by this one.
        closeCall('replaced');
        lock = { frameIndex: 0, scramblerOffset: CODED_BITS, syncLosses: 0 };
        call = { lastMs: baseMs + at * BIT_MS, frames: 0 };
        emit({ atMs: baseMs + at * BIT_MS, frame: 'header', header: parsed, errors: { sync: syncErr, corrected: dec.corrected } });
        at += FRAME_SYNC.length + CODED_BITS;
        continue;
      }
      // The terminator ends the packet.
      if (lock.frameIndex >= MIN_FRAMES_BEFORE_END && at + TERMINATOR_BITS <= bits.length) {
        const tailErr = matchAt(bits, at + (TERMINATOR_BITS - TERMINATOR_TAIL.length), TERMINATOR_TAIL, TERM_MAX_ERRORS);
        if (tailErr !== null) {
          stats.ends++;
          const frames = lock.frameIndex;
          const atMs = baseMs + at * BIT_MS;
          emit({ atMs, frame: 'end', frames, errors: { sync: tailErr } });
          call = null;
          dropLock();
          at += TERMINATOR_BITS;
          continue;
        }
      }
      const frame = take(bits, at, FRAME_BITS);
      if (!frame) break; // cut off: wait for more bits
      const atMs = baseMs + at * BIT_MS;
      if (isSyncPosition(lock.frameIndex)) {
        // A sync-substituted frame: the 72 voice bits ride the scrambler
        // like any voice (blanked); the 24-bit sync word replaces the
        // user data and is NOT scrambled. The 10-bit signal
        // rides through, the two M-sequences are judged.
        const base = VOICE_BITS + SYNC_SIGNAL_BITS;
        const m0 = frame.slice(base, base + MSEQ.length);
        const m1 = frame.slice(base + MSEQ.length, base + 2 * MSEQ.length);
        let err = 0;
        for (let i = 0; i < MSEQ.length; i++) {
          if ((m0[i] & 1) !== MSEQ[i]) err++;
          if ((m1[i] & 1) !== MSEQ[i]) err++;
        }
        const ok = err <= SYNC_MAX_ERRORS;
        if (ok) stats.syncOk++;
        else {
          stats.syncBad++;
          stats.missed++;
        }
        if (err > TRACK_MAX_ERRORS) {
          if (++lock.syncLosses >= SYNC_LOSSES_TO_DROP) {
            dropLock();
            at += FRAME_BITS;
            continue;
          }
        } else {
          lock.syncLosses = 0;
          call.lastMs = atMs;
        }
        stats.frames++;
        emit({ atMs, frame: 'sync', slowFrame: lock.frameIndex, syncOk: ok, errors: { sync: err } });
        lock.scramblerOffset += VOICE_BITS;
      } else {
        // A user frame: the voice bits are blanked, the slow-data
        // bytes are carried as-is after descrambling.
        const descrambled = scramble(frame, lock.scramblerOffset);
        const data = dataBytesOf(descrambled);
        stats.frames++;
        stats.slowData++;
        emit({
          atMs, frame: 'voice', slowFrame: lock.frameIndex, voice: null, data,
          errors: { sync: 0, corrected: 0 },
        });
        call.lastMs = atMs;
        call.frames = lock.frameIndex + 1;
        lock.scramblerOffset += FRAME_BITS;
      }
      lock.frameIndex++;
      at += FRAME_BITS;
    }
    stream.pos = at;
    // Trim the consumed prefix (the buffer grew for the whole
    // session). Times are relative to bits[0], so nothing else moves.
    if (stream.pos > TRIM_AT) {
      const cut = stream.pos - LOOKBACK;
      stream.bits = stream.bits.slice(cut);
      stream.pos -= cut;
    }
  }

  return {
    /** Feed transmit-order channel bits; `atMs` is the time of `incoming[0]`. */
    writeBits(incoming, atMs = 0) {
      // Bits still buffered precede the new ones: bits[0] is that much earlier.
      const baseMs = atMs - stream.bits.length * BIT_MS;
      for (const b of incoming) stream.bits.push(b & 1);
      scan(baseMs);
    },
    /** Close an idle call: CALL_TIMEOUT_MS without good frames ends the row. */
    tick(nowMs) {
      if (call !== null && nowMs - call.lastMs > CALL_TIMEOUT_MS) {
        closeCall('timeout');
        dropLock();
      }
    },
    /** Bits held in the buffer (bounded). */
    buffered() {
      return stream.bits.length;
    },
    stats() {
      return { ...stats };
    },
    /**
     * Drop the buffered bits and the lock, keep the counters and the open
     * call (its 1 s timeout still ends the row): bits demodulated
     * at one block rate are never joined with the next rate's.
     */
    resync() {
      stream.bits = [];
      stream.pos = 0;
      dropLock();
    },
    reset() {
      stream.bits = [];
      stream.pos = 0;
      lock = null;
      call = null;
      for (const k of Object.keys(stats)) stats[k] = 0;
    },
  };
}

/**
 * Demodulate complex GMSK samples to transmit-order bits
 * (GMSK at 4 800 bit/s). Fixed-timing integrate-and-dump with a
 * maximum-energy offset search (the spec's convention, starting values).
 * @returns {{ bits: number[], offset: number }}
 */
export function demodulate(I, Q, { rateHz = 24_000 } = {}) {
  const sps = Math.round(rateHz / BIT_RATE);
  const n = Math.min(I.length, Q.length);
  const freq = new Float64Array(n);
  for (let i = 1; i < n; i++) {
    const dot = I[i] * I[i - 1] + Q[i] * Q[i - 1];
    const cross = Q[i] * I[i - 1] - Q[i - 1] * I[i];
    freq[i] = (Math.atan2(cross, dot) / (2 * Math.PI)) * rateHz;
  }
  let offset = 0;
  let best = -Infinity;
  for (let o = 0; o < sps; o++) {
    let score = 0;
    let count = 0;
    for (let k = o; k + sps <= n; k += sps) {
      let sum = 0;
      for (let i = k; i < k + sps; i++) sum += freq[i];
      score += Math.abs(sum / sps);
      count++;
    }
    if (count > 0 && score > best) {
      best = score;
      offset = o;
    }
  }
  const bits = [];
  for (let k = offset; k + sps <= n; k += sps) {
    let sum = 0;
    for (let i = k; i < k + sps; i++) sum += freq[i];
    bits.push(sum >= 0 ? 1 : 0);
  }
  return { bits, offset };
}

/**
 * A stateful GMSK demodulator for streaming blocks: the timing offset is
 * acquired once, symbols are counted from the stream start, and whole
 * symbols only are emitted, so no symbol is lost or repeated at block
 * boundaries. One trailing sample is kept for discriminator continuity.
 */
export function createDemodulator({ rateHz = 24_000 } = {}) {
  const sps = Math.round(rateHz / BIT_RATE);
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
      if (offset === null && iBuf.length >= sps * 40) {
        offset = demodulate(Float32Array.from(iBuf), Float32Array.from(qBuf), { rateHz }).offset;
      }
      if (offset === null) return [];
      const bits = [];
      for (;;) {
        const first = offset + symbolsOut * sps;
        if (drop + iBuf.length < first + sps) break;
        let sum = 0;
        for (let a = first; a < first + sps; a++) sum += freqAt(a);
        bits.push(sum >= 0 ? 1 : 0);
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
    },
  };
}
