// What the guest page accepts from the signaling server (BridgeRoom → guest)
// and, inside `from-host`, from the host. Two rules:
//
// - Types are checked strictly, extra keys are IGNORED. A page that is
//   already open must keep working against newer Durable Object code (a
//   deploy can swap the code under a hibernated socket), so
//   a field added later must not make this page drop the frame. The host's
//   own payloads (same protocol version as this page) are checked with an
//   exact field set.
// - Unknown frame types are dropped, never thrown on. The server only
//   relays; nothing it sends may crash the page. Lookups by a type the
//   message supplies go through Object.hasOwn, so "constructor" or
//   "__proto__" cannot reach Object.prototype.
//
// Byte fields travel as base64url. Decoding can throw (TypeError from our
// own check, a DOMException from atob), so every decode here catches
// everything and reports "not valid" instead.
import { fromBase64url } from '../bytes.js';
import { GUEST_ID_RE, MAX_SDP_CHARS } from '../messages.js';
import { MAX_SIGNAL_BYTES } from '../protocol.js';

const REJECT_REASONS = ['password', 'protocol', 'full', 'busy', 'rate'];
const PAYLOAD_TYPES = ['cpace1', 'cpace3', 'cand', 'reanswer'];
const MAX_ICE_SERVERS = 8;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
// No keys beyond `t` and the listed ones; a missing key fails in the decoder.
const hasOnly = (o, keys) => isObj(o) && Object.keys(o).every(k => k === 't' || keys.includes(k));
const isRetryAfter = v => v === undefined || (Number.isInteger(v) && v >= 0 && v <= 3600);

function isIceServer(s) {
  if (!isObj(s)) return false;
  const urls = [].concat(s.urls);
  return urls.length > 0 && urls.every(u => typeof u === 'string' && /^(stun|turns?):/.test(u))
    && (s.username === undefined || typeof s.username === 'string')
    && (s.credential === undefined || typeof s.credential === 'string');
}

const FRAMES = {
  hello: m => (m.version === null || m.version === undefined || typeof m.version === 'string')
    && Number.isInteger(m.protocol) && typeof m.guestId === 'string' && GUEST_ID_RE.test(m.guestId),
  'from-host': m => isObj(m.payload) && PAYLOAD_TYPES.includes(m.payload.t),
  admitted: () => true,
  rejected: m => REJECT_REASONS.includes(m.reason) && isRetryAfter(m.retryAfter),
  turn: m => Array.isArray(m.iceServers) && m.iceServers.length <= MAX_ICE_SERVERS && m.iceServers.every(isIceServer)
    && (m.turnError === undefined || typeof m.turnError === 'string'),
  'host-offline': () => true,
  ended: () => true,
  // e.g. { code: 'turn-limit' }: a third `turn` on one socket.
  error: m => typeof m.code === 'string' && m.code.length <= 40,
};

/** { ok: true, msg } for a frame the guest understands, else { ok: false, reason }. */
export function parseRoomFrame(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'notText' };
  if (raw.length > MAX_SIGNAL_BYTES) return { ok: false, reason: 'tooLarge' };
  let msg;
  try { msg = JSON.parse(raw); } catch { return { ok: false, reason: 'notJson' }; }
  if (!isObj(msg) || typeof msg.t !== 'string') return { ok: false, reason: 'notMessage' };
  if (!Object.hasOwn(FRAMES, msg.t)) return { ok: false, reason: 'unknownType' };
  return FRAMES[msg.t](msg) ? { ok: true, msg } : { ok: false, reason: 'badShape' };
}

function bytes(text, length) {
  if (typeof text !== 'string' || text.length > 128) return null;
  try {
    const out = fromBase64url(text);
    return out.length === length ? out : null;
  } catch {
    return null;
  }
}

/** cpace1 { sid, yHost } → { sid: 16 bytes, yHost: 32 bytes } or null. */
export function readCpace1(payload) {
  if (!hasOnly(payload, ['sid', 'yHost'])) return null;
  const sid = bytes(payload?.sid, 16);
  const yHost = bytes(payload?.yHost, 32);
  return sid && yHost ? { sid, yHost } : null;
}

/** cpace3 / reanswer { sdp, mac } → { sdp, mac } (mac stays base64url) or null. */
export function readSdpPayload(payload) {
  if (!hasOnly(payload, ['sdp', 'mac'])) return null;
  const { sdp, mac } = payload;
  if (typeof sdp !== 'string' || sdp.length === 0 || sdp.length > MAX_SDP_CHARS) return null;
  if (!bytes(mac, 32)) return null;
  return { sdp, mac };
}
