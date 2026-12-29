// Clean-room implementation of DMR Tier II/III signalling decoding, written
// from a specification built on ETSI TS 102 361-1/-2/-4
// and textbooks. No GPL/LGPL decoder source was consulted.
// The layer-2
// event engine: per-slot voice-call tracking (start at an LC header or the
// first good embedded LC, end at a terminator, any data burst or 1 s of
// voice silence), embedded-LC assembly over a voice superframe, Short-LC
// assembly from the CACH, and one-shot CSBK / data-header / system events.
// Talker Alias, GPS, SDS and payloads are counted, never parsed; privacy
// stop points are honoured before any event leaves.
import { decodeCsbk } from './csbk.js';
import { decodeDataHeader } from './dataHeader.js';
import { decodeEmbeddedLc, decodeShortLc, decodeVoiceLc, parseFullLc, parseShortLc } from './lc.js';
import {
  TRELLIS_CRC_MASKS, checkConfirmedBlock, checkMessageCrc32, decodeTrellisBlock,
  deframeRate1, rate1Octets,
} from './trellis.js';

// 1 s without a voice burst on a slot ends the call.
export const CALL_SILENCE_MS = 1000;
// The CACH Short-LC fragment order (01 first, 11, 11, 10).
const CACH_ORDER = [1, 3, 3, 2];
// Voice-superframe embedded fragments live in bursts B, C, D, E.
const EMB_LETTERS = ['B', 'C', 'D', 'E'];
const EMB_LCSS = [1, 3, 3, 2];

/**
 * @param {{ emit: (event: object) => void }} options
 * `emit` receives call events ({ type: 'call', action: 'start'|'update'|'end',
 * slot, cc, group, dst, src, encrypted, direct, atMs, endAtMs?, emergency? }),
 * one-shot events ({ type: 'csbk'|'dataHeader'|'system', ... }) and nothing
 * else. No IDs ever reach stats().
 */
export function createLayer2({ emit }) {
  const slots = { 1: newSlot(), 2: newSlot() };
  const counts = {
    voiceBursts: 0, dataBursts: 0, rcBursts: 0, calls: 0, callEnds: 0, timeouts: 0,
    headers: 0, terminators: 0, embeddedOk: 0, embeddedBad: 0, embeddedAbandoned: 0,
    shortLcOk: 0, shortLcBad: 0, activity: 0, nullShortLc: 0,
    csbk: 0, csbkCounted: 0, csbkBad: 0, mbcHeaders: 0,
    dataHeaders: 0, dataHeadersBad: 0, systems: 0,
    piHeaders: 0, idle: 0, payloadCounted: 0, mbcContinuation: 0, unknownDt: 0,
    countedLc: 0, unknownFlco: 0, manufacturer: 0, encryptedCalls: 0,
    dataBlocksOk: 0, dataBlocksBad: 0, dataDuplicates: 0,
    dataMessagesOk: 0, dataMessagesBad: 0, diversityFallbacks: 0,
    tier1Bursts: 0, tier1Calls: 0,
    // Bursts that threw inside layer 2: the run goes on, but a
    // rising count is visible instead of silent.
    burstErrors: 0,
  };

  function newSlot() {
    return {
      call: null, lastVoiceAtMs: -Infinity,
      embFrags: [], embStarted: false,
      tier1: { latched: false },
      data: null, standalone: null, recent: null,
    };
  }

  // The Short LC rides consecutive CACH bursts of BOTH slots (four CACH =
  // 120 ms): one channel-wide assembler, not per slot.
  const cachAsm = { started: false, payloads: [] };

  // Tier I diversity: the two channels carry the
  // same message one burst apart, so each slot's session completes the same
  // packet. The first completed copy is reported; a later copy with the same
  // signature is counted, never reported twice.
  let lastDataMsg = null;
  function dataMsgDuplicate(sig, atMs) {
    if (lastDataMsg && atMs - lastDataMsg.atMs < 1000
      && lastDataMsg.sig.length === sig.length
      && lastDataMsg.sig.every((v, i) => v === sig[i])) {
      counts.dataDuplicates++;
      return true;
    }
    lastDataMsg = { sig, atMs };
    return false;
  }

  function sameCall(a, b) {
    if (!a || !b) return false;
    if ((a.cc ?? null) !== (b.cc ?? null)) return false;
    // Null IDs are "not heard yet" and match anything (late entry).
    if (a.dst !== null && b.dst !== null && (a.dst !== b.dst || a.src !== b.src)) return false;
    if (a.dst !== null && b.dst !== null && (a.group ?? null) !== (b.group ?? null)) return false;
    // Not the encrypted flag: a PI header marks the call while its LCs stay
    // clear, so the flag is sticky, never a fork (adoptLearned keeps it).
    return true;
  }

  function adoptLearned(call, lc) {
    if (call.dst === null && lc.dst !== undefined && lc.dst !== null) {
      call.dst = lc.dst;
      call.src = lc.src ?? null;
      call.group = lc.group ?? null;
    }
    if (call.cc === null && lc.cc !== undefined && lc.cc !== null) call.cc = lc.cc;
    if (lc.encrypted && !call.encrypted) {
      call.encrypted = true;
      counts.encryptedCalls++;
    }
  }

  function startCall(S, slot, atMs, fields) {
    endCall(S, slot, atMs, true);
    const call = {
      slot, cc: fields.cc ?? null, group: fields.group ?? null,
      dst: fields.dst ?? null, src: fields.src ?? null,
      encrypted: fields.encrypted ?? false, direct: fields.direct ?? false,
      emergency: fields.emergency ?? false, mode: fields.mode ?? null,
      startAtMs: atMs, lastAtMs: atMs, ended: false,
    };
    S.call = call;
    S.lastVoiceAtMs = atMs;
    counts.calls++;
    if (call.encrypted) counts.encryptedCalls++;
    if (call.mode === 'tier1') counts.tier1Calls++;
    emit({ type: 'call', action: 'start', ...callFields(call), atMs });
    return call;
  }

  function callFields(call) {
    return {
      slot: call.slot, cc: call.cc, group: call.group, dst: call.dst, src: call.src,
      encrypted: call.encrypted, direct: call.direct, emergency: call.emergency,
      mode: call.mode ?? null,
    };
  }

  // Tier I detection: the MS CACHs of a
  // continuous train carry Short LCs (Null messages when idle). One
  // CRC-valid Short LC assembled from the PHY's tentative MS reads latches
  // Tier I on both slots. A noisy guard's reads essentially never form the
  // LCSS order plus three Hamming rows plus the CRC-8 (and carry AT = 1),
  // while a real train assembles within ~120 ms of capture. Only the latch
  // is reported: the payloads themselves stay signalling, never content.
  const tier1Asm = { started: false, payloads: [] };

  function feedTier1Cach(burst) {
    const m = burst && burst.msCach;
    if (!m || !m.ok || m.at !== 1) {
      if (tier1Asm.started) {
        tier1Asm.started = false;
        tier1Asm.payloads = [];
      }
      return;
    }
    const want = [1, 3, 3, 2][tier1Asm.payloads.length];
    if (!tier1Asm.started || m.lcss !== want) {
      tier1Asm.started = m.lcss === 1;
      tier1Asm.payloads = tier1Asm.started ? [m.payload17 & 0x1ffff] : [];
      return;
    }
    tier1Asm.payloads.push(m.payload17 & 0x1ffff);
    if (tier1Asm.payloads.length !== 4) return;
    const r = decodeShortLc(tier1Asm.payloads);
    tier1Asm.started = false;
    tier1Asm.payloads = [];
    if (r.ok) {
      slots[1].tier1.latched = true;
      slots[2].tier1.latched = true;
    }
  }

  /** A latched Tier I slot marks its live call (mode 'tier1'), once per call. */
  function adoptTier1(S, atMs) {
    const call = S.call;
    if (!call || call.ended || call.mode === 'tier1' || !S.tier1.latched) return;
    call.mode = 'tier1';
    counts.tier1Calls++;
    updateCall(S, atMs);
  }

  function updateCall(S, atMs, lc = null) {
    const call = S.call;
    if (!call || call.ended) return;
    if (lc) adoptLearned(call, lc);
    call.lastAtMs = atMs;
    S.lastVoiceAtMs = atMs;
    emit({ type: 'call', action: 'update', ...callFields(call), atMs: call.startAtMs, endAtMs: atMs });
  }

  function endCall(S, slot, atMs, silent = false) {
    const call = S.call;
    if (!call || call.ended) return;
    call.ended = true;
    call.endAtMs = silent ? atMs : Math.max(atMs, call.lastAtMs);
    S.call = null;
    S.embStarted = false;
    S.embFrags = [];
    counts.callEnds++;
    emit({ type: 'call', action: 'end', ...callFields(call), atMs: call.startAtMs, endAtMs: call.endAtMs });
  }

  /** An LC (header, terminator or embedded) on a slot: start or refresh the call. */
  function onLc(S, slot, burst, lc) {
    if (lc.kind === 'counted') {
      counts.countedLc++;
      if (S.call) updateCall(S, burst.atMs);
      return;
    }
    if (lc.kind === 'unknown') {
      counts.unknownFlco++;
      return;
    }
    if (lc.manufacturer) {
      counts.manufacturer++;
      if (!S.call) startCall(S, slot, burst.atMs, { cc: burst.cc, encrypted: false, direct: burst.direct, mode: S.tier1.latched ? 'tier1' : null });
      else updateCall(S, burst.atMs);
      return;
    }
    const fields = {
      cc: burst.cc, group: lc.group ?? null, dst: lc.dst ?? null, src: lc.src ?? null,
      encrypted: lc.encrypted ?? false, direct: burst.direct, emergency: lc.emergency ?? false,
    };
    if (lc.stop === 'E2') {
      fields.dst = null;
      fields.src = null;
      fields.group = null;
    }
    if (S.tier1.latched) fields.mode = 'tier1';
    if (S.call && sameCall(S.call, fields)) {
      adoptLearned(S.call, { ...fields, cc: burst.cc });
      if (fields.emergency) S.call.emergency = true;
      updateCall(S, burst.atMs);
      return;
    }
    startCall(S, slot, burst.atMs, fields);
  }

  function txPositions(bits) {
    const out = new Array(196);
    for (let i = 0; i < 98; i++) out[i] = bits[i] ? 1 : 0;
    for (let i = 0; i < 98; i++) out[98 + i] = bits[166 + i] ? 1 : 0;
    return out;
  }

  function onData(S, slot, burst) {
    const dt = burst.dataType;
    counts.dataBursts++;
    // Any data burst but a rate-3/4 / rate-1 block abandons a message in
    // flight (a DT 6 header re-arms below).
    if (dt !== 8 && dt !== 10) S.data = null;
    if (dt === 1 || dt === 2) {
      const r = decodeVoiceLc(txPositions(burst.bits), dt);
      if (!r.ok) {
        if (S.call && dt === 2) endCall(S, slot, burst.atMs);
        return;
      }
      const lc = parseFullLc(r.octets9);
      if (dt === 1) {
        // A repeated header with the same identity updates the row:
        // onLc starts a new call only when the identity changed.
        counts.headers++;
        onLc(S, slot, burst, lc);
      } else {
        counts.terminators++;
        if (lc.kind === 'counted') {
          counts.countedLc++;
          if (S.call) endCall(S, slot, burst.atMs);
          return;
        }
        if (lc.kind !== 'unknown' && !lc.manufacturer) {
          if (S.call && sameCall(S.call, { ...S.call, ...lcFields(lc, burst) })) {
            adoptLearned(S.call, lcFields(lc, burst));
            endCall(S, slot, burst.atMs);
          } else if (S.call) {
            endCall(S, slot, burst.atMs);
            onLc(S, slot, burst, lc);
            endCall(S, slot, burst.atMs);
          } else {
            onLc(S, slot, burst, lc);
            endCall(S, slot, burst.atMs);
          }
        } else if (S.call) {
          endCall(S, slot, burst.atMs);
        }
      }
      return;
    }
    if (dt === 0) {
      // A PI header: blanked by the PHY, never parsed; the current call is
      // marked encrypted but the speech item continues.
      counts.piHeaders++;
      if (S.call && !S.call.encrypted) {
        S.call.encrypted = true;
        counts.encryptedCalls++;
        updateCall(S, burst.atMs);
      }
      return;
    }
    if (dt === 3 || dt === 4) {
      const mbc = dt === 4;
      const src = burst.sync ? syncSourceOf(burst.sync) : (burst.direct ? 'ms' : 'bs');
      const r = decodeCsbk(txPositions(burst.bits), { mbc, syncSource: src });
      endCall(S, slot, burst.atMs);
      if (!r.ok) {
        counts.csbkBad++;
        return;
      }
      if (mbc) counts.mbcHeaders++;
      if (r.csbk.op === 'counted') {
        counts.csbkCounted++;
        return;
      }
      counts.csbk++;
      emit({
        type: 'csbk', slot, cc: burst.cc, direct: burst.direct, atMs: burst.atMs,
        csbk: r.csbk,
      });
      return;
    }
    if (dt === 6) {
      const r = decodeDataHeader(txPositions(burst.bits));
      endCall(S, slot, burst.atMs);
      if (!r.ok) {
        counts.dataHeadersBad++;
        return;
      }
      counts.dataHeaders++;
      emit({
        type: 'dataHeader', slot, cc: burst.cc, direct: burst.direct, atMs: burst.atMs,
        header: r.header,
      });
      // An unconfirmed (DPF 2) or confirmed (DPF 3) header arms a rate-3/4 /
      // rate-1 message session: the blocks that follow are
      // decoded through trellis.js and judged by their CRCs.
      if ((r.header.dpf === 2 || r.header.dpf === 3) && Number.isInteger(r.header.bf) && r.header.bf > 0) {
        S.data = {
          dpf: r.header.dpf, confirmed: r.header.dpf === 3, bf: r.header.bf,
          dt: undefined, blocks: [], user: [], pending: null,
          lastTc: null, lastSerial: null, lastOctets: null,
          cc: burst.cc, dst: r.header.dst ?? null, src: r.header.src ?? null,
          group: r.header.gi === 1 ? true : r.header.gi === 0 ? false : null,
        };
      }
      S.standalone = null;
      S.recent = null;
      return;
    }
    if (dt === 8 || dt === 10) {
      onDataBlock(S, slot, burst);
      return;
    }
    // Payloads, idle, MBC continuation: counted, never parsed.
    // Any data burst after a voice superframe ends the speech item.
    if (dt === 5) counts.mbcContinuation++;
    else if (dt === 9) counts.idle++;
    else if (dt === 7 || dt === 11) counts.payloadCounted++;
    else counts.unknownDt++;
    endCall(S, slot, burst.atMs);
  }

  function burstTc(burst) {
    if (Number.isInteger(burst.tc)) return burst.tc;
    if (burst.cach && Number.isInteger(burst.cach.tc)) return burst.cach.tc;
    return null;
  }

  function decodeDataBurst(dt, tx) {
    if (dt === 8) return decodeTrellisBlock(tx);
    const d = deframeRate1(tx);
    if (!d.ok) return { ok: false, octets: null };
    return { ok: true, octets: rate1Octets(d.info) };
  }

  function readSerial(octets, confirmedLen) {
    return (octets[confirmedLen + 1] ?? 0) & 0x7f;
  }

  function equalOctets(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if ((a[i] & 255) !== (b[i] & 255)) return false;
    return true;
  }

  function failBlock(sess) {
    counts.dataBlocksBad++;
    counts.payloadCounted++;
    if (sess) sess.pending = null;
  }

  /**
   * A rate-3/4 (DT 8) or rate-1 (DT 10) block.
   * The trellis output is judged by the CRC-9 (confirmed blocks) and, for
   * the last block of a session, the message CRC-32 — never trusted on its
   * own. An encrypted call's payloads are counted, never stored or reported
   * (the stop point moved from the PHY to this parser, because the
   * Data Type must be read to know the block is data).
   */
  function onDataBlock(S, slot, burst) {
    const dt = burst.dataType;
    const tc = burstTc(burst);
    const confirmedLen = dt === 8 ? 16 : 22;
    const plainLen = dt === 8 ? 18 : 24;
    const mask = dt === 8 ? TRELLIS_CRC_MASKS.rate34 : TRELLIS_CRC_MASKS.rate1;
    if (S.call && S.call.encrypted) {
      counts.payloadCounted++;
      S.data = null;
      endCall(S, slot, burst.atMs);
      return;
    }
    const tx = txPositions(burst.bits);
    const dec = decodeDataBurst(dt, tx);
    endCall(S, slot, burst.atMs);
    if (!dec.ok) {
      counts.dataBlocksBad++;
      counts.payloadCounted++;
      return;
    }
    // The other channel's copy of the just-consumed block, arriving after
    // its session already closed (always the case for a final block's twin
    // on one slot): counted, never reopened.
    if (S.recent && S.recent.dt === dt && tc !== null && S.recent.tc !== null && tc !== S.recent.tc
      && equalOctets(dec.octets, S.recent.octets)) {
      counts.dataDuplicates++;
      return;
    }
    let sess = S.data;
    if (sess && sess.dt !== undefined && sess.dt !== dt) {
      sess = null; // coding changed mid-message: abandon, treat as standalone
      S.data = null;
    }
    if (sess && sess.dt === undefined) sess.dt = dt;
    if (sess && sess.confirmed) {
      consumeConfirmed(S, slot, burst, sess, dec.octets, tc, mask, confirmedLen, true);
    } else if (sess) {
      consumeUnconfirmed(S, slot, burst, sess, dec.octets, tc, plainLen, true);
    } else {
      S.data = null;
      consumeStandalone(S, slot, burst, dec.octets, tc, mask, confirmedLen, dt);
    }
  }

  /**
   * A confirmed block inside a session. Diversity: the two
   * Tier I channels carry identical traffic one burst apart, so a failed
   * first copy is held as pending and the next burst with the same serial is
   * its twin; channel 1 (TC 0) wins whenever it passes. A twin with the
   * serial of an already consumed block is the other channel's copy: it is
   * counted, never appended twice.
   */
  function consumeConfirmed(S, slot, burst, sess, octets, tc, mask, confirmedLen, framed) {
    const serial = readSerial(octets, confirmedLen);
    // The other channel's copy of an already consumed block (same serial;
    // standalone: same serial on the other channel) is counted, never stored.
    if (sess.lastSerial !== null && serial === sess.lastSerial
      && (framed || tc === null || sess.lastTc === null || tc !== sess.lastTc)) {
      counts.dataDuplicates++;
      return;
    }
    if (sess.pending && sess.pending.serial !== serial) {
      // The pending copy belonged to an older block whose twin never came.
      failBlock(sess);
    }
    const r = checkConfirmedBlock(octets, confirmedLen, mask);
    if (!r.ok) {
      if (sess.pending && sess.pending.serial === serial) {
        // Both channel copies failed the judge.
        failBlock(sess);
        return;
      }
      sess.pending = { octets, serial, tc };
      return;
    }
    if (sess.pending && sess.pending.serial === serial) counts.diversityFallbacks++;
    sess.pending = null;
    counts.dataBlocksOk++;
    S.recent = { dt: sess.dt, octets, tc };
    if (framed) {
      sess.blocks.push({ serial });
      sess.user.push(r.data);
      sess.lastSerial = serial;
      sess.lastTc = tc;
      if (sess.blocks.length === sess.bf) finalizeSession(S, slot, burst, sess);
    } else {
      sess.lastSerial = serial;
      sess.lastTc = tc;
      const coding = sess.dt === 8 ? 'rate34' : 'rate1';
      if (dataMsgDuplicate(['single', coding, serial, r.data.length, burst.cc], burst.atMs)) return;
      emit({
        type: 'data', slot, cc: burst.cc, direct: burst.direct,
        mode: S.tier1.latched ? 'tier1' : null, atMs: burst.atMs,
        dst: null, src: null, group: null,
        data: {
          coding, confirmed: true,
          blocks: 1, octets: r.data.length, serial,
        },
      });
    }
  }

  /** An unconfirmed block inside a session: no per-block judge exists, so the block is appended; a Tier I twin (same octets, other channel) is counted once. */
  function consumeUnconfirmed(S, slot, burst, sess, octets, tc, plainLen, framed) {
    const data = Uint8Array.from(octets.slice(0, plainLen));
    if (sess.lastTc !== null && tc !== null && tc !== sess.lastTc && sess.lastOctets && equalOctets(data, sess.lastOctets)) {
      counts.dataDuplicates++;
      return;
    }
    counts.dataBlocksOk++;
    S.recent = { dt: sess.dt, octets, tc };
    if (framed) {
      sess.blocks.push({ serial: null });
      sess.user.push(data);
      sess.lastTc = tc;
      sess.lastOctets = data;
      if (sess.blocks.length === sess.bf) finalizeSession(S, slot, burst, sess);
    }
  }

  /** A block with no header context: a confirmed block that passes its CRC-9 is reported alone; anything else is counted, never parsed. */
  function consumeStandalone(S, slot, burst, octets, tc, mask, confirmedLen, dt) {
    if (!S.standalone || S.standalone.dt !== dt) S.standalone = { lastSerial: null, lastTc: null, pending: null, dt };
    consumeConfirmed(S, slot, burst, S.standalone, octets, tc, mask, confirmedLen, false);
  }

  /** The last block of a session: the message CRC-32 over user data + pads judges the whole packet. Only metadata is reported, never content. */
  function finalizeSession(S, slot, burst, sess) {
    if (sess.pending) failBlock(sess);
    const stream = sess.user.flatMap(o => Array.from(o));
    const crcOk = stream.length >= 4 && checkMessageCrc32(stream);
    if (crcOk) {
      counts.dataMessagesOk++;
      const coding = sess.dt === 8 ? 'rate34' : 'rate1';
      const sig = ['message', coding, sess.confirmed ? 1 : 0, sess.blocks.length,
        stream.length - 4, sess.dst, sess.src, stream.slice(-4).join(',')];
      if (!dataMsgDuplicate(sig, burst.atMs)) {
        emit({
          type: 'data', slot, cc: sess.cc ?? burst.cc, direct: burst.direct,
          mode: S.tier1.latched ? 'tier1' : null, atMs: burst.atMs,
          dst: sess.dst, src: sess.src, group: sess.group,
          data: {
            coding, confirmed: sess.confirmed,
            blocks: sess.blocks.length, octets: stream.length - 4,
          },
        });
      }
    } else {
      counts.dataMessagesBad++;
    }
    S.data = null;
  }

  function lcFields(lc, burst) {
    return {
      cc: burst.cc, group: lc.group ?? null, dst: lc.dst ?? null, src: lc.src ?? null,
      encrypted: lc.encrypted ?? false,
    };
  }

  function onVoice(S, slot, burst) {
    counts.voiceBursts++;
    S.lastVoiceAtMs = burst.atMs;
    if (burst.cc !== null && S.call && S.call.cc === null) {
      S.call.cc = burst.cc;
      updateCall(S, burst.atMs);
    }
    if (burst.superframe === 'A') {
      S.embStarted = false;
      S.embFrags = [];
      S.data = null; // a new speech item abandons a data message in flight
      if (!S.call) {
        // Late entry: voice with no LC yet; IDs stay null until one arrives.
        startCall(S, slot, burst.atMs, { cc: burst.cc, direct: burst.direct, mode: S.tier1.latched ? 'tier1' : null });
      } else {
        updateCall(S, burst.atMs);
      }
      return;
    }
    if (burst.superframe === 'F' || burst.superframe === null) return;
    // Bursts B … E: the embedded LC, unless this burst carries an RC or a
    // null-embedded type where the fragment belongs (LCSS 00).
    if (!burst.emb || burst.emb.lcss === 0) {
      if (S.embStarted) {
        counts.embeddedAbandoned++;
        S.embStarted = false;
        S.embFrags = [];
      }
      if (S.call) updateCall(S, burst.atMs);
      return;
    }
    const want = EMB_LETTERS[S.embFrags.length];
    const wantLcss = EMB_LCSS[S.embFrags.length];
    if (!S.embStarted) {
      if (burst.superframe !== 'B' || burst.emb.lcss !== 1) {
        if (S.call) updateCall(S, burst.atMs);
        return;
      }
      S.embStarted = true;
      S.embFrags = [];
    }
    if (burst.superframe !== want || burst.emb.lcss !== wantLcss) {
      counts.embeddedAbandoned++;
      S.embStarted = false;
      S.embFrags = [];
      if (S.call) updateCall(S, burst.atMs);
      return;
    }
    if (burst.cc !== null && S.call && S.call.cc === null) {
      S.call.cc = burst.cc;
    }
    S.embFrags.push(embeddedBits(burst.bits));
    if (S.embFrags.length === 4) {
      S.embStarted = false;
      const frags = S.embFrags;
      S.embFrags = [];
      const r = decodeEmbeddedLc(frags);
      if (!r.ok) {
        counts.embeddedBad++;
        if (S.call) updateCall(S, burst.atMs);
        return;
      }
      counts.embeddedOk++;
      onLc(S, slot, burst, parseFullLc(r.octets9));
      return;
    }
    // Fragments alone start nothing: the call starts at the first GOOD
    // embedded LC (or at A), never at a lone B (late entry).
    if (S.call) updateCall(S, burst.atMs);
  }

  function onCach(slot, burst) {
    const cach = burst.cach;
    if (!cach || typeof cach.payload17 !== 'number') return;
    const want = CACH_ORDER[cachAsm.payloads.length];
    if (!cachAsm.started) {
      if (cach.lcss !== 1) return;
      cachAsm.started = true;
      cachAsm.payloads = [];
    }
    if (cach.lcss !== want) {
      cachAsm.started = cach.lcss === 1;
      cachAsm.payloads = cach.lcss === 1 ? [cach.payload17] : [];
      return;
    }
    cachAsm.payloads.push(cach.payload17);
    if (cachAsm.payloads.length === 4) {
      const payloads = cachAsm.payloads;
      cachAsm.started = false;
      cachAsm.payloads = [];
      const r = decodeShortLc(payloads);
      if (!r.ok) {
        counts.shortLcBad++;
        return;
      }
      counts.shortLcOk++;
      const parsed = parseShortLc(r);
      if (parsed.kind === 'system') {
        counts.systems++;
        emit({
          type: 'system', slot, cc: burst.cc, direct: burst.direct, atMs: burst.atMs,
          system: parsed,
        });
      } else if (parsed.kind === 'activity') {
        counts.activity++;
      } else {
        counts.nullShortLc++;
      }
    }
  }

  return {
    onBurst(burst) {
      if (!burst || (burst.slot !== 1 && burst.slot !== 2)) return;
      const S = slots[burst.slot];
      try {
        // A repeater-sourced SYNC is never Tier I.
        if (burst.sync && !burst.sync.startsWith('ms')) {
          slots[1].tier1.latched = false;
          slots[2].tier1.latched = false;
        }
        feedTier1Cach(burst);
        if (S.tier1.latched && burst.sync && burst.sync.startsWith('ms')) counts.tier1Bursts++;
        if (burst.cach) onCach(burst.slot, burst);
        if (burst.kind === 'voice') onVoice(S, burst.slot, burst);
        else if (burst.kind === 'data') onData(S, burst.slot, burst);
        else if (burst.kind === 'rc') counts.rcBursts++;
        adoptTier1(S, burst.atMs);
      } catch {
        // A malformed burst ends the slot's assembly, never the run.
        counts.burstErrors++;
        S.embStarted = false;
        S.embFrags = [];
      }
    },
    /** Ends calls silent for CALL_SILENCE_MS. */
    tick(atMs) {
      for (const slot of [1, 2]) {
        const S = slots[slot];
        if (S.call && !S.call.ended && atMs - S.lastVoiceAtMs >= CALL_SILENCE_MS) {
          counts.timeouts++;
          endCall(S, slot, S.lastVoiceAtMs);
        }
      }
    },
    reset() {
      slots[1] = newSlot();
      slots[2] = newSlot();
      cachAsm.started = false;
      cachAsm.payloads = [];
      tier1Asm.started = false;
      tier1Asm.payloads = [];
      lastDataMsg = null;
      // The counters went on across a reset.
      for (const k of Object.keys(counts)) counts[k] = 0;
    },
    stats() {
      return { ...counts };
    },
  };
}

function syncSourceOf(sync) {
  if (sync.startsWith('bs')) return 'bs';
  if (sync.startsWith('ms')) return 'ms';
  return 'ts';
}

/** The 32 embedded bits of a voice burst (positions 116 … 147). */
function embeddedBits(bits) {
  return Array.from(bits.slice(116, 148)).map(v => (v ? 1 : 0));
}
