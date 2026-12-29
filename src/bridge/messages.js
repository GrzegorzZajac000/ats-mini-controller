// Strict validators for every message the bridge accepts from another party
// (signaling and the DataChannels). Anything not matching exactly — unknown type, extra
// key, wrong type, out-of-range number, oversized frame — is refused. Each
// returns { ok: true, msg } or { ok: false, reason }.
import { GUEST_COMMANDS, GUEST_MODES } from './commands.js';
import { MAX_CTL_BYTES, MAX_SIGNAL_BYTES, MAX_SMALL_SIGNAL_BYTES } from './protocol.js';

const fail = reason => ({ ok: false, reason });
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
const isStr = (v, max, re) => typeof v === 'string' && v.length <= max && (!re || re.test(v));
const isNumOrNull = v => v === null || (typeof v === 'number' && Number.isFinite(v));
const isIntOrNull = (v, min, max) => v === null || isInt(v, min, max);
// stepIdx/bandwidthIdx: the firmware prints LABELS ('5k', '100k', '4.0k', 'Auto';
// parseSerialLog keeps them as strings), not indexes. An index or null stays valid.
const isLabelOrIdx = v => v === null || isInt(v, 0, 255) || (typeof v === 'string' && v.length >= 1 && v.length <= 16);
const B64URL = /^[A-Za-z0-9_-]+$/;
export const GUEST_ID_RE = /^[A-Za-z0-9_-]{8,16}$/;
export const MAX_SDP_CHARS = 60000;

function parse(raw, maxBytes) {
  if (typeof raw !== 'string') return fail('notText');
  if (raw.length > maxBytes) return fail('tooLarge');
  let msg;
  try { msg = JSON.parse(raw); } catch { return fail('notJson'); }
  if (!isObj(msg) || typeof msg.t !== 'string') return fail('notMessage');
  return { ok: true, msg };
}

/** Keys allowed per message type; `t` is always allowed. */
function exactKeys(msg, keys) {
  return Object.keys(msg).every(k => k === 't' || keys.includes(k));
}

const SHAPES = {
  // guest → host, ctl DataChannel
  tune: m => exactKeys(m, ['id', 'hz', 'mode']) && isInt(m.id, 0, 2 ** 31) && isInt(m.hz, 1000, 300_000_000) && (m.mode === undefined || GUEST_MODES.includes(m.mode)),
  cmd: m => exactKeys(m, ['id', 'name']) && isInt(m.id, 0, 2 ** 31) && GUEST_COMMANDS.includes(m.name),
  recall: m => exactKeys(m, ['id', 'slotNumber']) && isInt(m.id, 0, 2 ** 31) && isInt(m.slotNumber, 1, 99),
  release: m => exactKeys(m, []),
  reoffer: m => exactKeys(m, ['sdp', 'mac']) && isStr(m.sdp, MAX_SDP_CHARS) && isStr(m.mac, 64, B64URL),
  // host → guest, ctl DataChannel
  session: m => exactKeys(m, ['protocol', 'device', 'control', 'commands', 'bands', 'modes'])
    && isInt(m.protocol, 1, 1000) && isObj(m.device) && exactKeys(m.device, ['label', 'firmware']) && isStr(m.device.label, 64) && isStr(m.device.firmware, 32)
    && typeof m.control === 'boolean' && Array.isArray(m.commands) && m.commands.every(c => GUEST_COMMANDS.includes(c))
    && Array.isArray(m.bands) && m.bands.length <= 64 && m.bands.every(b => isStr(b, 16))
    && Array.isArray(m.modes) && m.modes.every(x => GUEST_MODES.includes(x)),
  slots: m => exactKeys(m, ['slots']) && Array.isArray(m.slots) && m.slots.length <= 99 && m.slots.every(s => isObj(s)
    && exactKeys(s, ['slotNumber', 'band', 'frequency', 'mode', 'name']) && isInt(s.slotNumber, 1, 99) && isStr(s.band, 16)
    && isInt(s.frequency, 0, 300_000_000) && isStr(s.mode, 8) && isStr(s.name, 16)),
  lease: m => exactKeys(m, ['holder', 'holderNumber']) && (m.holder === null || isStr(m.holder, 16, GUEST_ID_RE)) && (m.holderNumber === undefined || (m.holder !== null && isInt(m.holderNumber, 1, 99))),
  result: m => exactKeys(m, ['id', 'ok', 'reason']) && isInt(m.id, 0, 2 ** 31) && typeof m.ok === 'boolean' && (m.reason === undefined || isStr(m.reason, 40)),
  // iceRestart: the host renewed its TURN credentials, so the guest must restart
  // ICE. The guest stays the only offerer: it sends `reoffer {sdp, mac}` (guest
  // key) and the host answers `reanswer {sdp, mac}` (host key); a host-sent
  // `reoffer` is never valid.
  notice: m => exactKeys(m, ['kind']) && ['stopping', 'controlOff', 'controlOn', 'radioLost', 'radioBack', 'audioLost', 'audioBack', 'kicked', 'iceRestart'].includes(m.kind),
  reanswer: m => exactKeys(m, ['sdp', 'mac']) && isStr(m.sdp, MAX_SDP_CHARS) && isStr(m.mac, 64, B64URL),
  // host → guest, state DataChannel
  state: m => exactKeys(m, ['seq', 'frequencyHz', 'mode', 'bandName', 'stepIdx', 'bandwidthIdx', 'agcIdx', 'rssi', 'snr'])
    && isInt(m.seq, 0, 2 ** 53) && isInt(m.frequencyHz, 0, 300_000_000) && isStr(m.mode, 8) && isStr(m.bandName, 16)
    && isLabelOrIdx(m.stepIdx) && isLabelOrIdx(m.bandwidthIdx) && isIntOrNull(m.agcIdx, 0, 255) && isNumOrNull(m.rssi) && isNumOrNull(m.snr),
};

function check(raw, maxBytes, types) {
  const p = parse(raw, maxBytes);
  if (!p.ok) return p;
  if (!types.includes(p.msg.t)) return fail('unknownType');
  if (!Object.hasOwn(SHAPES, p.msg.t)) return fail('unknownType');
  return SHAPES[p.msg.t](p.msg) ? p : fail('badShape');
}

export const validateGuestCtl = raw => check(raw, MAX_CTL_BYTES, ['tune', 'cmd', 'recall', 'release', 'reoffer']);
export const validateHostCtl = raw => check(raw, MAX_CTL_BYTES, ['session', 'slots', 'lease', 'result', 'notice', 'reanswer']);
export const validateState = raw => check(raw, MAX_CTL_BYTES, ['state']);

// ── Signaling (WebSocket frames the BridgeRoom DO accepts) ──
const PAYLOAD_TYPES = ['cpace1', 'cpace2', 'cpace3', 'cand', 'reoffer', 'reanswer'];
const isPayload = p => isObj(p) && PAYLOAD_TYPES.includes(p.t);
const SIGNAL = {
  host: {
    claim: m => exactKeys(m, ['hostToken']) && isStr(m.hostToken, 64, B64URL) && m.hostToken.length >= 43,
    reclaim: m => exactKeys(m, ['hostToken']) && isStr(m.hostToken, 64, B64URL) && m.hostToken.length >= 43,
    to: m => exactKeys(m, ['guestId', 'payload']) && isStr(m.guestId, 16, GUEST_ID_RE) && isPayload(m.payload),
    admit: m => exactKeys(m, ['guestId']) && isStr(m.guestId, 16, GUEST_ID_RE),
    reject: m => exactKeys(m, ['guestId', 'reason', 'retryAfter']) && isStr(m.guestId, 16, GUEST_ID_RE) && ['password', 'protocol', 'full', 'busy'].includes(m.reason) && (m.retryAfter === undefined || isInt(m.retryAfter, 0, 3600)),
    'turn-refresh': m => exactKeys(m, []),
    close: m => exactKeys(m, []),
  },
  guest: {
    join: m => exactKeys(m, ['protocol']) && isInt(m.protocol, 1, 1000),
    'to-host': m => exactKeys(m, ['payload']) && isPayload(m.payload),
    turn: m => exactKeys(m, []),
  },
};

export function validateSignal(role, raw) {
  if (typeof role !== 'string' || !Object.hasOwn(SIGNAL, role)) return fail('unknownRole');
  const shapes = SIGNAL[role];
  const p = parse(raw, MAX_SIGNAL_BYTES);
  if (!p.ok) return p;
  if (!Object.hasOwn(shapes, p.msg.t)) return fail('unknownType');
  const shape = shapes[p.msg.t];
  const carriesPayload = p.msg.t === 'to' || p.msg.t === 'to-host';
  if (!carriesPayload && raw.length > MAX_SMALL_SIGNAL_BYTES) return fail('tooLarge');
  return shape(p.msg) ? p : fail('badShape');
}
