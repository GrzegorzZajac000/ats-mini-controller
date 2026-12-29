// WebRTC helpers shared by the host and the guest of the
// remote bridge. Pure functions over the browser's
// RTCPeerConnection / RTCDataChannel objects, so the unit tests can drive
// them with fakes. Browser and Node; the Worker never imports this file (it
// reaches @noble through cpace.js). Relative imports only.
import { fromBase64url, toBase64url } from './bytes.js';
import { confirmationTag, verifyConfirmation } from './cpace.js';

export { MAC_LABELS, MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER } from './cpace.js';
import { MAX_CTL_BYTES } from './protocol.js';

/**
 * Both DataChannels are negotiated out of band (the same id on both sides),
 * so neither side waits for a `datachannel` event and the other peer cannot
 * open a channel of its own. The guest is always the offerer: it calls
 * createChannels(pc) BEFORE createOffer(), so the offer carries the SCTP
 * m-line; the host calls it right after creating its connection.
 */
export const CHANNELS = Object.freeze({
  state: Object.freeze({ label: 'state', id: 0, negotiated: true, ordered: false, maxRetransmits: 0 }),
  ctl: Object.freeze({ label: 'ctl', id: 1, negotiated: true, ordered: true }),
});

export function createChannels(pc) {
  const open = ({ label, ...options }) => pc.createDataChannel(label, options);
  const state = open(CHANNELS.state);
  const ctl = open(CHANNELS.ctl);
  return { state, ctl };
}

/** ICE `all` (direct paths win, privacy is secondary), one bundle. */
export function rtcConfig(iceServers) {
  return { iceServers: Array.isArray(iceServers) ? iceServers : [], iceTransportPolicy: 'all', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' };
}

/**
 * Opus receiver preferences (RFC 7587): mono, 32 kbps, in-band FEC, no DTX
 * (the spike measured that DTX never engages on radio hiss). The SENDER reads
 * them from its remote description, so the host applies this to its own copy
 * of the guest's offer, after checking the MAC over the text the guest sent.
 */
export const OPUS_PARAMS = Object.freeze({ stereo: '0', 'sprop-stereo': '0', usedtx: '0', useinbandfec: '1', maxaveragebitrate: '32000' });

export function mungeOpus(sdp, params = OPUS_PARAMS) {
  if (typeof sdp !== 'string') return sdp;
  const eol = sdp.includes('\r\n') ? '\r\n' : '\n';
  const pts = [...sdp.matchAll(/^a=rtpmap:(\d+) opus\/48000(?:\/2)?\s*$/gim)].map(m => m[1]);
  if (pts.length === 0) return sdp;
  const lines = sdp.split(eol);
  const out = [];
  for (const line of lines) {
    const fmtp = line.match(/^a=fmtp:(\d+) (.*)$/);
    if (fmtp && pts.includes(fmtp[1])) {
      const kept = fmtp[2].split(';').map(p => p.trim()).filter(p => p && !Object.hasOwn(params, p.split('=')[0]));
      out.push(`a=fmtp:${fmtp[1]} ${[...kept, ...Object.entries(params).map(([k, v]) => `${k}=${v}`)].join(';')}`);
      continue;
    }
    out.push(line);
    const rtpmap = line.match(/^a=rtpmap:(\d+) opus\/48000/i);
    if (rtpmap && !lines.some(l => l.startsWith(`a=fmtp:${rtpmap[1]} `))) {
      out.push(`a=fmtp:${rtpmap[1]} ${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(';')}`);
    }
  }
  return out.join(eol);
}

// ── Trickle ICE through the signaling room (`cand` payloads) ──

export const CAND_BATCH_MAX = 8;
export const CAND_BATCH_MS = 100;
const MAX_CANDIDATE_CHARS = 512;

const candidateInit = c => ({
  candidate: typeof c?.candidate === 'string' ? c.candidate : '',
  sdpMid: typeof c?.sdpMid === 'string' ? c.sdpMid : null,
  sdpMLineIndex: Number.isInteger(c?.sdpMLineIndex) ? c.sdpMLineIndex : null,
});

/** `{ t: 'cand', candidates }` for at most CAND_BATCH_MAX candidates. */
export function encodeCandidates(list) {
  return { t: 'cand', candidates: list.slice(0, CAND_BATCH_MAX).map(candidateInit) };
}

/**
 * The candidates of a received `cand` payload as RTCIceCandidateInit[], or
 * null when anything is malformed: not an array, empty, more than 8, a
 * candidate that is not a string of at most 512 characters, an sdpMid that is
 * not a string or null, an sdpMLineIndex that is not an integer or null, or
 * any key that does not belong. Never throws.
 */
export function decodeCandidates(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload) || payload.t !== 'cand') return null;
  if (!Object.keys(payload).every(k => k === 't' || k === 'candidates')) return null;
  const list = payload.candidates;
  if (!Array.isArray(list) || list.length === 0 || list.length > CAND_BATCH_MAX) return null;
  const out = [];
  for (const c of list) {
    if (c === null || typeof c !== 'object' || Array.isArray(c)) return null;
    if (!Object.keys(c).every(k => k === 'candidate' || k === 'sdpMid' || k === 'sdpMLineIndex')) return null;
    if (typeof c.candidate !== 'string' || c.candidate.length > MAX_CANDIDATE_CHARS) return null;
    const mid = c.sdpMid ?? null;
    const index = c.sdpMLineIndex ?? null;
    if (!(mid === null || typeof mid === 'string')) return null;
    if (!(index === null || Number.isInteger(index))) return null;
    out.push({ candidate: c.candidate, sdpMid: mid, sdpMLineIndex: index });
  }
  return out;
}

/**
 * Collects local candidates for `delayMs` (or until `maxBatch` wait) and sends
 * one `cand` payload per batch: fewer frames per join keeps every socket
 * under the room's frame budget. add(null) (end of candidates) and flush()
 * send what waits now; close() sends what waits and stops.
 */
export function createCandidateBatcher({ send, delayMs = CAND_BATCH_MS, maxBatch = CAND_BATCH_MAX, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let pending = [];
  let timer = null;
  let closed = false;
  const flush = () => {
    if (timer !== null) { clearTimer(timer); timer = null; }
    if (pending.length === 0) return;
    const batch = pending;
    pending = [];
    send(encodeCandidates(batch));
  };
  return {
    add(candidate) {
      if (closed) return;
      if (candidate === null || candidate === undefined) { flush(); return; }
      if (typeof candidate.candidate !== 'string' || candidate.candidate === '') return;
      pending.push(candidateInit(candidate));
      if (pending.length >= maxBatch) flush();
      else if (timer === null) timer = setTimer(() => { timer = null; flush(); }, delayMs);
    },
    flush,
    close() {
      if (closed) return;
      flush();
      closed = true;
    },
  };
}

/**
 * Applies remote candidates, queuing them until the remote description is
 * set (they can overtake the SDP they belong to). push(payload) → false for
 * a malformed payload; call drain() right after setRemoteDescription.
 */
export function createRemoteCandidates(pc) {
  let queue = [];
  const apply = list => Promise.all(list.map(c => pc.addIceCandidate(c).catch(() => {})));
  return {
    push(payload) {
      const list = decodeCandidates(payload);
      if (!list) return false;
      if (pc.remoteDescription) apply(list);
      else queue.push(...list);
      return true;
    },
    drain() { const list = queue; queue = []; return apply(list); },
  };
}

/**
 * For ICE restarts negotiated over the `ctl` DataChannel, which carries no
 * `cand` messages: wait until gathering completes (or `timeoutMs`, the
 * spike's 5 s cap), then read pc.localDescription.sdp, which holds them.
 */
export const RESTART_GATHER_MS = 5000;

export const RESTART_GATHER_START_MS = 1000;

/**
 * `afterRestart`: right after a restart's setLocalDescription a browser may
 * still report 'complete' for a moment (the state change is queued), so a
 * 'complete' seen first is not trusted: wait up to 1 s for the switch to
 * 'gathering', then for 'complete', all inside the same `timeoutMs` cap.
 */
export function waitForGathering(pc, timeoutMs = RESTART_GATHER_MS, { setTimer = setTimeout, clearTimer = clearTimeout, afterRestart = false } = {}) {
  if (pc.iceGatheringState === 'complete' && !afterRestart) return Promise.resolve('complete');
  return new Promise(resolve => {
    let started = pc.iceGatheringState !== 'complete';
    let startTimer = null;
    let timer = null;
    const done = result => {
      pc.removeEventListener('icegatheringstatechange', check);
      if (timer !== null) clearTimer(timer);
      if (startTimer !== null) clearTimer(startTimer);
      resolve(result);
    };
    function check() {
      const st = pc.iceGatheringState;
      if (st !== 'complete') started = true;
      if (st === 'complete' && started) done('complete');
    }
    timer = setTimer(() => done('timeout'), timeoutMs);
    if (!started) {
      // Never saw the switch: the restart gathered nothing new (or already finished).
      startTimer = setTimer(() => { startTimer = null; started = true; check(); }, RESTART_GATHER_START_MS);
    }
    pc.addEventListener('icegatheringstatechange', check);
  });
}

// ── SDP binding ──

/**
 * base64url of confirmationTag(key, { label, sid, yHost, yGuest, sdp }):
 * cpace2 and reoffer with the guest key, cpace3 and reanswer with the host
 * key, over exactly the SDP string that travels; `label` is the message's
 * type (MAC_LABEL_*), so a MAC made for one type never verifies as another.
 */
export const sdpMac = (key, label, { sid, yHost, yGuest }, sdp) => toBase64url(confirmationTag(key, { label, sid, yHost, yGuest, sdp }));

/** False (never throws) for a wrong key or label, another SDP, or a mac that is not base64url. */
export function verifySdpMac(key, label, transcript, sdp, mac) {
  if (typeof sdp !== 'string' || typeof mac !== 'string') return false;
  let tag;
  try { tag = fromBase64url(mac); } catch { return false; }
  return verifyConfirmation(key, { ...transcript, label, sdp }, tag);
}

/**
 * The SDP's ICE username fragment: the session-level `a=ice-ufrag:` (it
 * precedes every m= line), else the first media section's; null when there
 * is none. An ICE restart always brings a new one (RFC 8839), so a reoffer
 * whose ufrag is the one in use is a replay.
 */
export function iceUfrag(sdp) {
  if (typeof sdp !== 'string') return null;
  const match = sdp.match(/^a=ice-ufrag:(\S+)\s*$/m);
  return match ? match[1] : null;
}

// ── Path and delay, from getStats() ──

/**
 * { path: 'direct' | 'relay' | null, rttMs, local, remote } from an
 * RTCStatsReport (or any Map-like of stats). 'relay' when either end of the
 * selected pair is a TURN relay candidate.
 */
export function pathFromStats(stats) {
  let pair = null;
  stats.forEach(s => { if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId) ?? pair; });
  if (!pair) stats.forEach(s => { if (!pair && s.type === 'candidate-pair' && s.nominated && s.state === 'succeeded') pair = s; });
  if (!pair) return { path: null, rttMs: null, local: null, remote: null };
  const local = stats.get(pair.localCandidateId)?.candidateType ?? null;
  const remote = stats.get(pair.remoteCandidateId)?.candidateType ?? null;
  const rttMs = Number.isFinite(pair.currentRoundTripTime) ? Math.round(pair.currentRoundTripTime * 1000) : null;
  return { path: local === 'relay' || remote === 'relay' ? 'relay' : 'direct', rttMs, local, remote };
}

export async function readPath(pc) {
  try { return pathFromStats(await pc.getStats()); } catch { return { path: null, rttMs: null, local: null, remote: null }; }
}

/** JSON on an open channel; false when it is not open or the message is over 16 KB. */
export function sendJson(channel, msg) {
  if (!channel || channel.readyState !== 'open') return false;
  const text = JSON.stringify(msg);
  if (text.length > MAX_CTL_BYTES) return false;
  try { channel.send(text); return true; } catch { return false; }
}
