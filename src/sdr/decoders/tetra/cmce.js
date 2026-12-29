// Clean-room implementation of TETRA V+D signalling decoding, written
// from a specification built on ETSI EN 300 392-2
// and textbooks. No GPL/LGPL decoder source was consulted.
// CMCE call signalling (table 14.66); SDS and STATUS are
// counted only: their content bits are never stored, shown or logged.
// Calls (the spec's convention): identity = (call identifier, calling SSI or
// null, called SSI/group or null from the grant/allocation context); start
// at the first D-SETUP, end at D-RELEASE / disconnect-cause-carrying
// D-DISCONNECT or 60 s without a CMCE PDU for the id. Rows carry SSIs live
// only, never stored. D-SETUP's three type-2 P-bits
// follow table 14.15; D-DISCONNECT (table 14.9) has the
// D-RELEASE shape (call id + disconnect cause + O-bit).
export const CMCE_PDU = Object.freeze({
  0b00000: 'alert', 0b00001: 'proceeding', 0b00010: 'connect', 0b00011: 'connectAck',
  0b00100: 'disconnect', 0b00101: 'info', 0b00111: 'setup', 0b00110: 'release', 0b01000: 'status',
  0b01111: 'sds', 0b01110: 'restore', 0b10000: 'facility', 0b11111: 'notSupported',
});
/**
 * TX-control PDUs (table 14.66, EN 300 392-2 V3.8.1 p. 312,
 * re-read): 01001 D-TX CEASED, 01010 D-TX CONTINUE, 01011 D-TX GRANTED,
 * 01100 D-TX WAIT, 01101 D-TX INTERRUPT. 01110 is D-CALL-RESTORE. Each
 * carries the call identifier (14) right after the PDU type (tables 14.6,
 * 14.16–14.20); counted, and only that call stays alive.
 */
export const CMCE_TX_CONTROL = Object.freeze([0b01001, 0b01010, 0b01011, 0b01100, 0b01101]);
/** A call id with no CMCE PDU for this long ends. */
export const CALL_TIMEOUT_MS = 60_000;
/** CPTI values (table 14.43): 01 SSI, 10 TSI (SSI + extension). */
export const CPTI_SSI = 0b01;
export const CPTI_TSI = 0b10;
/** Disconnect cause 10100 "called party requires encryption": clear, shown. */
export const CAUSE_NEEDS_ENCRYPTION = 0b10100;
export const CAUSE_USER = 0b00001;

function intOf(bits, from, len) {
  let v = 0;
  for (let i = 0; i < len; i++) v = (v << 1) | (bits[from + i] & 1);
  return v >>> 0;
}

function asBits(bits) {
  return bits instanceof Uint8Array ? bits : Uint8Array.from(bits ?? []);
}

/** Name a disconnect cause; only the values the spec prints get names. */
export function causeText(cause) {
  if (cause === CAUSE_USER) return 'user requested';
  if (cause === CAUSE_NEEDS_ENCRYPTION) return 'called party requires encryption';
  return `cause ${cause}`;
}

/**
 * Parse the D-SETUP PDU (table 14.15, p. 291; annex E.1.1): PDU type + call
 * id (14) + time-out (4) + hook (1) + simplex/duplex (1) + basic service
 * (8) + grant (2) + TX permission (1) + priority (4) + O-bit; with the
 * O-bit set, the type-2 elements each behind its own P-bit: notification
 * indicator (6), temporary address (24), calling party type identifier
 * (2) with the conditional calling party SSI (24, CPTI 01) or SSI +
 * extension (24 + 24, CPTI 10). The temporary address is skipped, never
 * read out. Type-3/4 elements after them are not read. Short input parses
 * as counted.
 */
export function parseSetup(bits) {
  const b = asBits(bits);
  if (b.length < 41 || intOf(b, 0, 5) !== 0b00111) {
    return Object.freeze({ pdu: 'setup', ok: false, counted: true });
  }
  const pdu = {
    pdu: 'setup', ok: true,
    callId: intOf(b, 5, 14),
    timeout: intOf(b, 19, 4),
    hook: b[23] & 1,
    simplex: b[24] & 1,
    basicService: intOf(b, 25, 8),
    grant: intOf(b, 33, 2),
    txPermission: b[35] & 1,
    priority: intOf(b, 36, 4),
    calling: null, callingExt: null, cpti: null,
  };
  if ((b[40] & 1) === 1) {
    const short = () => Object.freeze({ ...pdu, ok: false, counted: true });
    let pos = 41;
    for (const len of [6, 24]) {
      if (pos >= b.length) return short();
      if ((b[pos++] & 1) === 1) {
        if (pos + len > b.length) return short();
        pos += len;
      }
    }
    if (pos >= b.length) return short();
    if ((b[pos++] & 1) === 1) {
      if (pos + 2 > b.length) return short();
      const cpti = intOf(b, pos, 2);
      pos += 2;
      pdu.cpti = cpti;
      if (cpti === CPTI_SSI || cpti === CPTI_TSI) {
        if (pos + 24 > b.length) return short();
        pdu.calling = intOf(b, pos, 24);
        pos += 24;
        if (cpti === CPTI_TSI) {
          if (pos + 24 > b.length) return short();
          pdu.callingExt = intOf(b, pos, 24);
        }
      }
    }
  }
  return Object.freeze(pdu);
}

/**
 * Parse D-CONNECT (table 14.7): PDU type + call id (14) + time-out (4) +
 * hook (1) + simplex/duplex (1) + grant (2) + TX permission (1) + call
 * ownership (1) + O-bit. Optionals past the O-bit are counted only.
 */
export function parseConnect(bits) {
  const b = asBits(bits);
  if (b.length < 30 || intOf(b, 0, 5) !== 0b00010) {
    return Object.freeze({ pdu: 'connect', ok: false, counted: true });
  }
  return Object.freeze({
    pdu: 'connect', ok: true,
    callId: intOf(b, 5, 14),
    timeout: intOf(b, 19, 4),
    hook: b[23] & 1,
    simplex: b[24] & 1,
    grant: intOf(b, 25, 2),
    txPermission: b[27] & 1,
    ownership: b[28] & 1,
  });
}

/**
 * Parse D-RELEASE (table 14.12) and D-DISCONNECT in the same shape: PDU
 * type + call id (14) + disconnect cause (5) + O-bit. The cause is clear
 * and shown, including 10100.
 */
export function parseRelease(bits) {
  const b = asBits(bits);
  if (b.length < 25) return Object.freeze({ pdu: 'release', ok: false, counted: true });
  const type = intOf(b, 0, 5);
  if (type !== 0b00110 && type !== 0b00100) {
    return Object.freeze({ pdu: 'release', ok: false, counted: true });
  }
  const cause = intOf(b, 19, 5);
  return Object.freeze({
    pdu: type === 0b00100 ? 'disconnect' : 'release', ok: true,
    callId: intOf(b, 5, 14), cause, causeText: causeText(cause),
  });
}

/**
 * Parse one CMCE PDU (table 14.66). D-SETUP, D-CONNECT,
 * D-RELEASE and D-DISCONNECT parse field-exact; TX-control and
 * D-CALL-RESTORE are counted with their call identifier (it
 * keeps only that call alive); D-ALERT, D-CALL-PROCEEDING, D-CONNECT-ACK
 * and D-FACILITY are counted (the call continues); D-STATUS and D-SDS-DATA are counted with
 * only the presence (and the SDTI value) leaving the parser — the 16–64
 * content bits and the status value never do.
 */
export function parseCmce(bits) {
  const b = asBits(bits);
  if (b.length < 5) return Object.freeze({ pdu: 'unknown', counted: true });
  const type = intOf(b, 0, 5);
  if (type === 0b00111) return parseSetup(b);
  if (type === 0b00010) return parseConnect(b);
  if (type === 0b00110 || type === 0b00100) return parseRelease(b);
  if (type === 0b01000) return Object.freeze({ pdu: 'status', counted: true });
  if (type === 0b01111) {
    if (b.length < 7) return Object.freeze({ pdu: 'sds', counted: true });
    return Object.freeze({ pdu: 'sds', sdti: intOf(b, 5, 2), counted: true });
  }
  const callIdOf = () => (b.length >= 19 ? intOf(b, 5, 14) : null);
  if (CMCE_TX_CONTROL.includes(type)) return Object.freeze({ pdu: 'txControl', txType: type, callId: callIdOf(), counted: true });
  if (type === 0b01110) return Object.freeze({ pdu: 'restore', callId: callIdOf(), counted: true });
  const name = CMCE_PDU[type];
  if (name) return Object.freeze({ pdu: name, counted: true });
  return Object.freeze({ pdu: 'unknown', counted: true });
}

/**
 * Track CMCE calls. `onCmce(pdu, ctx, atMs)` takes a parsed PDU with
 * `ctx` = { calling, called } resolved by the engine from the MAC address
 * (D-SETUP's address is the called party; D-CONNECT's is the
 * calling MS, 14.7.1.4, which only fills a calling party not heard yet and
 * never touches the called one); `tick(atMs)` ends calls silent for
 * CALL_TIMEOUT_MS. Emits { type: 'call', action: 'start'|'update'|'end',
 * callId, calling, called, encrypted, atMs, endAtMs?, cause? }.
 */
export function createCallTracker({ emit, timeoutMs = CALL_TIMEOUT_MS } = {}) {
  const calls = new Map();
  const counts = { setup: 0, connect: 0, release: 0, disconnect: 0, timeouts: 0, txControl: 0, sds: 0, status: 0, control: 0 };
  const fire = ev => emit?.(ev);

  function onCmce(pdu, ctx = {}, atMs = 0) {
    if (!pdu || pdu.ok === false) return;
    const calling = ctx.calling ?? pdu.calling ?? null;
    const called = ctx.called ?? null;
    if (pdu.pdu === 'setup') {
      const prev = calls.get(pdu.callId);
      if (prev) fire(endEv(prev, atMs, null));
      const call = { callId: pdu.callId, calling, called, encrypted: false, startAtMs: atMs, lastAtMs: atMs };
      calls.set(pdu.callId, call);
      counts.setup++;
      fire({ type: 'call', action: 'start', callId: call.callId, calling, called, encrypted: false, atMs });
      return;
    }
    if (pdu.pdu === 'connect') {
      const call = calls.get(pdu.callId);
      counts.connect++;
      if (!call) return;
      call.lastAtMs = atMs;
      if (call.calling === null && calling !== null) call.calling = calling;
      fire({ type: 'call', action: 'update', callId: call.callId, calling: call.calling, called: call.called, encrypted: false, atMs: call.startAtMs, endAtMs: atMs });
      return;
    }
    if (pdu.pdu === 'release' || pdu.pdu === 'disconnect') {
      const call = calls.get(pdu.callId);
      if (pdu.pdu === 'release') counts.release++; else counts.disconnect++;
      if (!call) return;
      calls.delete(pdu.callId);
      fire(endEv(call, atMs, pdu.cause ?? null));
      return;
    }
    if (pdu.pdu === 'txControl' || pdu.pdu === 'restore') {
      if (pdu.pdu === 'txControl') counts.txControl++;
      else counts.control++;
      // Only the call the PDU names stays alive (its call identifier).
      const call = pdu.callId === null || pdu.callId === undefined ? null : calls.get(pdu.callId);
      if (call) call.lastAtMs = atMs;
      return;
    }
    if (pdu.pdu === 'sds') { counts.sds++; return; }
    if (pdu.pdu === 'status') { counts.status++; return; }
    counts.control++;
  }

  function endEv(call, atMs, cause) {
    return {
      type: 'call', action: 'end', callId: call.callId,
      calling: call.calling, called: call.called, encrypted: call.encrypted,
      atMs: call.startAtMs, endAtMs: Math.max(atMs, call.lastAtMs),
      ...(cause === null ? {} : { cause }),
    };
  }

  function tick(atMs) {
    for (const [id, call] of calls) {
      if (atMs - call.lastAtMs >= timeoutMs) {
        calls.delete(id);
        counts.timeouts++;
        fire(endEv(call, call.lastAtMs, null));
      }
    }
  }

  function reset() {
    calls.clear();
    for (const k of Object.keys(counts)) counts[k] = 0;
  }

  return { onCmce, tick, reset, stats: () => ({ ...counts, open: calls.size }) };
}
