// The CPace transcript as signaling payloads. The
// host side drives every join; the guest side mirrors the guest page's own join flow
// and is what the host's unit tests play the guest with. Every byte field
// travels as base64url; every SDP is bound to the CPace key by an HMAC over
// exactly the SDP string that travels (rtc.js sdpMac): cpace2 and reoffer
// with the guest key, cpace3 and reanswer with the host key, each MAC bound
// to its message type (the label), so the room cannot pass one off as
// another. Browser-only (cpace.js brings @noble); the Worker never imports
// this file.
//
// Rules this module enforces for its callers:
// - one handshake object per join: a fresh CPace initiator (new sid and
//   yHost) every time, finish() at most once — one password guess per join;
// - the host password passes validatePassword() before any CPace call;
// - ANY decoding or CPace error is a failed join, never an exception.
import { fromBase64url, toBase64url } from './bytes.js';
import {
  confirmationKeys, MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, respond, SID_BYTES, startInitiator,
} from './cpace.js';
import { validatePassword } from './password.js';
import { MAX_SDP_CHARS } from './messages.js';
import { sdpMac, verifySdpMac } from './rtc.js';

export { MAX_SDP_CHARS };
const SHARE_BYTES = 32;
const MAC_BYTES = 32;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const keysAre = (o, keys) => Object.keys(o).length === keys.length && keys.every(k => Object.hasOwn(o, k));
const isSdp = s => typeof s === 'string' && s.length > 0 && s.length <= MAX_SDP_CHARS;

function bytesOf(text, length) {
  if (typeof text !== 'string') return null;
  try {
    const bytes = fromBase64url(text);
    return bytes.length === length ? bytes : null;
  } catch {
    return null; // TypeError from our decoder or a DOMException from atob: a failed join either way
  }
}

/**
 * `{ t, sdp, mac }` checked against `key`, its MAC bound to `type` (each
 * message's MAC label is its type): { ok: true, sdp } | { ok: false, reason: 'shape' | 'mac' }.
 */
function checkSdp(payload, type, key, transcript) {
  if (!key || !isObj(payload) || payload.t !== type || !keysAre(payload, ['t', 'sdp', 'mac']) || !isSdp(payload.sdp)) return { ok: false, reason: 'shape' };
  if (!bytesOf(payload.mac, MAC_BYTES) || !verifySdpMac(key, type, transcript, payload.sdp, payload.mac)) return { ok: false, reason: 'mac' };
  return { ok: true, sdp: payload.sdp };
}

/**
 * Host side, one per guest join. Throws only for a password the policy
 * refuses (the Share dialog never lets one through).
 */
export function createHostHandshake({ password, roomId, random }) {
  if (!validatePassword(password).ok) throw new Error('password refused by the policy');
  const init = startInitiator({ password, roomId, ...(random ? { random } : {}) });
  let finished = false;
  let keys = null;
  let transcript = null;
  return {
    cpace1: () => ({ t: 'cpace1', sid: toBase64url(init.sid), yHost: toBase64url(init.yHost) }),
    /** { ok: true, sdp } or { ok: false, reason: 'shape' | 'password' | 'used' }. */
    acceptCpace2(payload) {
      if (finished) return { ok: false, reason: 'used' };
      finished = true;
      if (!isObj(payload) || payload.t !== 'cpace2' || !keysAre(payload, ['t', 'yGuest', 'sdp', 'mac']) || !isSdp(payload.sdp)) return { ok: false, reason: 'shape' };
      const share = bytesOf(payload.yGuest, SHARE_BYTES);
      if (!share || !bytesOf(payload.mac, MAC_BYTES)) return { ok: false, reason: 'shape' };
      let candidateKeys;
      try {
        candidateKeys = confirmationKeys(init.finish(share));
      } catch {
        return { ok: false, reason: 'password' };
      }
      const t = { sid: init.sid, yHost: init.yHost, yGuest: share };
      if (!verifySdpMac(candidateKeys.guestKey, MAC_LABEL_CPACE2, t, payload.sdp, payload.mac)) return { ok: false, reason: 'password' };
      keys = candidateKeys;
      transcript = t;
      return { ok: true, sdp: payload.sdp };
    },
    cpace3(answerSdp) {
      if (!keys) throw new Error('cpace3 before a verified cpace2');
      return { t: 'cpace3', sdp: answerSdp, mac: sdpMac(keys.hostKey, MAC_LABEL_CPACE3, transcript, answerSdp) };
    },
    acceptReoffer: payload => checkSdp(payload, MAC_LABEL_REOFFER, keys?.guestKey, transcript),
    reanswer(sdp) {
      if (!keys) throw new Error('reanswer before a verified cpace2');
      return { t: 'reanswer', sdp, mac: sdpMac(keys.hostKey, MAC_LABEL_REANSWER, transcript, sdp) };
    },
    get verified() { return keys !== null; },
  };
}

/** Guest side, one per join attempt (what the host's tests play the guest with; the guest page builds the same frames). */
export function createGuestHandshake({ password, roomId, random }) {
  let keys = null;
  let transcript = null;
  return {
    /** { ok: true } or { ok: false, reason: 'shape' | 'used' }. */
    acceptCpace1(payload) {
      if (keys) return { ok: false, reason: 'used' };
      if (!isObj(payload) || payload.t !== 'cpace1' || !keysAre(payload, ['t', 'sid', 'yHost'])) return { ok: false, reason: 'shape' };
      const sid = bytesOf(payload.sid, SID_BYTES);
      const yHost = bytesOf(payload.yHost, SHARE_BYTES);
      if (!sid || !yHost) return { ok: false, reason: 'shape' };
      try {
        const r = respond({ password, roomId, sid, yHost, ...(random ? { random } : {}) });
        keys = confirmationKeys(r.isk);
        transcript = { sid, yHost, yGuest: r.yGuest };
      } catch {
        return { ok: false, reason: 'shape' };
      }
      return { ok: true };
    },
    cpace2(offerSdp) {
      if (!keys) throw new Error('cpace2 before cpace1');
      return { t: 'cpace2', yGuest: toBase64url(transcript.yGuest), sdp: offerSdp, mac: sdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, offerSdp) };
    },
    /** { ok: true, sdp } or { ok: false, reason: 'shape' | 'mac' } (verify BEFORE setRemoteDescription). */
    acceptCpace3: payload => checkSdp(payload, MAC_LABEL_CPACE3, keys?.hostKey, transcript),
    reoffer(sdp) {
      if (!keys) throw new Error('reoffer before cpace1');
      return { t: 'reoffer', sdp, mac: sdpMac(keys.guestKey, MAC_LABEL_REOFFER, transcript, sdp) };
    },
    acceptReanswer: payload => checkSdp(payload, MAC_LABEL_REANSWER, keys?.hostKey, transcript),
  };
}
