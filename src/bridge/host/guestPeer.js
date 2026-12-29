// One guest's connection on the host: the
// CPace check of its join, then one RTCPeerConnection with the radio's audio
// and the two DataChannels. Created per join (a rejoin is a new peer with a
// new handshake), so a password guess is always one per join.
//
// While the peer is still connecting, local candidates trickle through the
// signaling room in small `cand` batches (after `cpace3`, never before it).
// Once connected the guest closes its WebSocket, so every later ICE restart
// (TURN renewal) is negotiated over `ctl` with full SDPs instead, and nothing
// more is sent through the room.
//
// A join whose first ICE attempt fails is NOT closed at once: the admitted guest asks the room for its own TURN credentials
// and re-offers (`reoffer`, MAC'd) through the room, which this peer answers
// with `reanswer` and a fresh connect window. The two ICE agents fail
// independently, so a room re-offer is answered while the join is still
// connecting and after cpace3 went out, whatever this side's own ICE state,
// at most twice per join. That can only happen while the
// guest's signaling socket is open, so a failed join ends when the room says
// the socket closed (`left`, either order). A peer that was connected and
// then fails is closed: the guest rejoins with a new join (section 7).
//
// Every re-offer (room or ctl) is MAC'd as a `reoffer` (a relabelled cpace2
// never verifies) and must carry a fresh `a=ice-ufrag`, different from the
// remote description in use (an earlier re-offer cannot be replayed). Only a
// re-offer that passes both uses up a room slot or the host's restart request.
import { createHostHandshake } from '../handshake.js';
import { validateGuestCtl } from '../messages.js';
import { HANDSHAKE_TIMEOUT_MS, MAX_INVALID_MESSAGES } from '../protocol.js';
import {
  RESTART_GATHER_MS, createCandidateBatcher, createChannels, createRemoteCandidates, iceUfrag, mungeOpus, readPath, rtcConfig,
  sendJson, waitForGathering,
} from '../rtc.js';

export const CONNECT_TIMEOUT_MS = 45_000;
export const KICK_FLUSH_MS = 250;
const EARLY_CANDIDATE_BATCHES = 20;
const MAX_ROOM_REOFFERS = 2; // a guest gets two `turn` replies per socket

/**
 * @param o.sendSignal   payload → void: relays one payload to this guest through the room
 * @param o.onVerdict    ({ ok: true } | { ok: false, reason }) once the guest's cpace2 is checked
 * @param o.onOpen       () once the connection and `ctl` are up (send session, lease, slots)
 * @param o.onIntent     (msg) a validated tune | cmd | recall | release
 * @param o.onClosed     (reason) exactly once: 'rejected' | 'timeout' | 'failed' | 'invalid' | 'kicked' | 'left' | 'stopped'
 * A callback that throws never breaks this peer's own state (its error goes to reportError, not to the caller).
 */
export function createGuestPeer({
  guestId, password, roomId, iceServers, track, stream,
  sendSignal, onVerdict, onOpen, onIntent, onClosed,
  RTCPeerConnectionImpl = globalThis.RTCPeerConnection, setTimer = setTimeout, clearTimer = clearTimeout, random,
}) {
  const hs = createHostHandshake({ password, roomId, ...(random ? { random } : {}) });
  // The session's callbacks run inside timers and browser events: a throw
  // there must not leave this peer half-closed. → false when it threw.
  const call = (fn, arg) => { try { fn?.(arg); return true; } catch (err) { globalThis.reportError?.(err); return false; } };
  let state = 'handshake';
  let currentTrack = track; // replaceTrack() before the answer: the connection is built with the newest
  let pc = null;
  let channels = null;
  let sender = null;
  let batcher = null;
  let remote = null;
  let early = [];
  let held = [];
  let answered = false;
  let invalidCount = 0;
  let handshakeTimer = null;
  let connectTimer = null;
  let servers = iceServers;
  let iceFailed = false; // this join's ICE failed: it ends once the guest's socket is gone (no re-offer can come)
  let roomReofferBusy = false; // a room reoffer is being answered: a second one meanwhile is invalid
  let kickTimer = null;
  let restartPending = false; // a host-requested ICE restart awaits the guest's ctl reoffer
  let roomReoffers = 0;
  let signalGone = false; // the room said this guest's signaling socket closed

  const stopTimers = () => {
    if (handshakeTimer !== null) clearTimer(handshakeTimer);
    if (connectTimer !== null) clearTimer(connectTimer);
    handshakeTimer = null;
    connectTimer = null;
  };

  function close(reason) {
    if (state === 'closed') return;
    state = 'closed';
    stopTimers();
    if (kickTimer !== null) clearTimer(kickTimer);
    kickTimer = null;
    batcher?.close(); // its send is gated on 'connecting': pending candidates are dropped
    held = [];
    try { channels?.ctl.close(); } catch { /* gone */ }
    try { channels?.state.close(); } catch { /* gone */ }
    try { pc?.close(); } catch { /* gone */ }
    call(onClosed, reason);
  }

  function armConnectTimer() {
    if (connectTimer !== null) clearTimer(connectTimer);
    connectTimer = setTimer(() => { connectTimer = null; if (state === 'connecting') close('timeout'); }, CONNECT_TIMEOUT_MS);
  }

  function invalid() {
    invalidCount += 1;
    if (invalidCount >= MAX_INVALID_MESSAGES) close('invalid');
  }

  function maybeOpen() {
    if (state !== 'connecting' || pc?.connectionState !== 'connected' || channels?.ctl.readyState !== 'open') return;
    state = 'connected';
    stopTimers();
    batcher?.close();
    call(onOpen);
  }

  // An ICE restart always brings a new ufrag: one equal to the remote description in use (or none) is a replay.
  const freshUfrag = sdp => {
    const next = iceUfrag(sdp);
    return next !== null && next !== iceUfrag(pc.remoteDescription?.sdp);
  };

  async function renegotiate(payload, via) {
    if (!pc || state === 'closed' || state === 'handshake') { invalid(); return; }
    const room = via === 'signal';
    // After connect nothing goes through the room. Before it, an answered join may re-offer,
    // one at a time, at most twice (two `turn` replies per socket).
    if (room && (state !== 'connecting' || !answered || roomReofferBusy || roomReoffers >= MAX_ROOM_REOFFERS)) { invalid(); return; }
    // Over ctl only the host's own restart request is answered, once.
    if (!room && !restartPending) { invalid(); return; }
    let v;
    try { v = hs.acceptReoffer(payload); } catch { v = { ok: false }; }
    if (!v.ok || !freshUfrag(v.sdp)) { invalid(); return; }
    // Only now does it use up a room slot or the request: a forged or replayed one spends nothing.
    if (room) { roomReoffers += 1; roomReofferBusy = true; } else restartPending = false;
    try {
      await pc.setRemoteDescription({ type: 'offer', sdp: mungeOpus(v.sdp) });
      await pc.setLocalDescription(await pc.createAnswer());
      if (via === 'ctl') {
        await waitForGathering(pc, RESTART_GATHER_MS, { setTimer, clearTimer, afterRestart: true });
        if (state === 'closed') return;
        sendJson(channels.ctl, hs.reanswer(pc.localDescription.sdp));
      } else {
        sendSignal(hs.reanswer(pc.localDescription.sdp));
        // The guest's own-TURN restart is a new attempt: a full window, and
        // the failure it answers no longer counts.
        if (state === 'connecting') { iceFailed = false; armConnectTimer(); }
      }
    } catch {
      restartPending = false;
      close('failed');
    } finally {
      if (room) roomReofferBusy = false;
    }
  }

  async function acceptOffer(payload) {
    if (state !== 'handshake') { invalid(); return; }
    if (handshakeTimer !== null) { clearTimer(handshakeTimer); handshakeTimer = null; }
    let verdict;
    try { verdict = hs.acceptCpace2(payload); } catch { verdict = { ok: false, reason: 'shape' }; }
    if (!verdict.ok) {
      call(onVerdict, { ok: false, reason: verdict.reason });
      close('rejected');
      return;
    }
    state = 'connecting';
    // A throw here may mean the room never heard `admit`: a failed join.
    if (!call(onVerdict, { ok: true })) { close('failed'); return; }
    if (state !== 'connecting') return;
    try {
      pc = new RTCPeerConnectionImpl(rtcConfig(servers));
      channels = createChannels(pc);
      channels.ctl.onopen = maybeOpen;
      channels.ctl.onmessage = event => {
        if (state === 'closed') return;
        try {
          const v = validateGuestCtl(event.data);
          if (!v.ok) { invalid(); return; }
          if (v.msg.t === 'reoffer') renegotiate(v.msg, 'ctl');
          else onIntent?.(v.msg);
        } catch { close('failed'); }
      };
      channels.ctl.onclose = () => close('left');
      channels.state.onmessage = () => invalid();
      batcher = createCandidateBatcher({ send: p => { if (state === 'connecting') sendSignal(p); }, setTimer, clearTimer });
      // Candidates gathered before cpace3 went out wait for it.
      pc.onicecandidate = event => {
        if (state !== 'connecting') return;
        if (answered) batcher.add(event.candidate);
        else held.push(event.candidate);
      };
      pc.onconnectionstatechange = () => {
        const cs = pc.connectionState;
        if (cs === 'connected') maybeOpen();
        else if (cs === 'closed') close('failed');
        else if (cs === 'failed') {
          // Still joining with the guest's socket open: wait for its TURN re-offer.
          if (state === 'connecting' && !signalGone) iceFailed = true;
          else close('failed');
        }
      };
      remote = createRemoteCandidates(pc);
      for (const p of early) remote.push(p);
      early = [];
      await pc.setRemoteDescription({ type: 'offer', sdp: mungeOpus(verdict.sdp) });
      await remote.drain();
      sender = pc.addTrack(currentTrack, stream);
      await pc.setLocalDescription(await pc.createAnswer());
      if (state === 'closed') return;
      sendSignal(hs.cpace3(pc.localDescription.sdp));
      answered = true;
      for (const c of held) batcher.add(c);
      held = [];
      armConnectTimer();
    } catch {
      close('failed');
    }
  }

  function dispatch(payload) {
    switch (payload?.t) {
      case 'cpace2': return acceptOffer(payload);
      case 'cand':
        if (state === 'connected' || state === 'closed') return undefined;
        if (remote) { if (!remote.push(payload)) invalid(); } else if (early.length < EARLY_CANDIDATE_BATCHES) early.push(payload);
        return undefined;
      case 'reoffer': return renegotiate(payload, 'signal');
      default: invalid(); return undefined;
    }
  }

  return {
    get guestId() { return guestId; },
    get state() { return state; },
    /** Sends cpace1 (a fresh initiator for this join) and starts the 20 s clock. */
    start() {
      sendSignal(hs.cpace1());
      handshakeTimer = setTimer(() => { handshakeTimer = null; if (state === 'handshake') close('timeout'); }, HANDSHAKE_TIMEOUT_MS);
    },
    /** A payload this guest sent through the room. Never throws. */
    handleSignal(payload) {
      try { return dispatch(payload); } catch { close('failed'); return undefined; }
    },
    /**
     * The room says this guest's signaling socket closed (`left`). Fatal before
     * its offer, and for a join whose ICE failed (its TURN re-offer cannot come
     * any more); a connecting peer otherwise goes on (the guest closes its
     * socket the moment it connects, often before this side sees `connected`).
     */
    signalClosed() {
      signalGone = true;
      if (state === 'handshake') close('left');
      else if (state === 'connecting' && iceFailed) close('failed');
    },
    /** A refused intent the session judged invalid (a command the radio lacks, an unknown slot…). */
    invalid,
    sendCtl: msg => sendJson(channels?.ctl, msg),
    sendState: msg => sendJson(channels?.state, msg),
    /** New TURN credentials: used by the next ICE gathering (after a restart). */
    setIceServers(next) {
      servers = next;
      try { pc?.setConfiguration({ ...pc.getConfiguration(), iceServers: next }); } catch { /* closed */ }
    },
    /** Asks the guest to re-offer over `ctl` (it is always the offerer). */
    requestRestart() {
      const sent = state === 'connected' && sendJson(channels?.ctl, { t: 'notice', kind: 'iceRestart' });
      if (sent) restartPending = true;
      return sent;
    },
    /** A new capture track; a peer still joining builds its connection with it. */
    replaceTrack(next) {
      currentTrack = next;
      if (sender) return sender.replaceTrack(next).then(() => true, () => false);
      return Promise.resolve(state !== 'closed');
    },
    path: () => (pc && state === 'connected' ? readPath(pc) : Promise.resolve({ path: null, rttMs: null, local: null, remote: null })),
    /** "Disconnect": tells the guest, then closes once the notice had time to leave. */
    kick() {
      if (state === 'closed' || kickTimer !== null) return;
      // No open ctl before 'connected' to carry the notice: end it now.
      if (state !== 'connected') { close('kicked'); return; }
      sendJson(channels?.ctl, { t: 'notice', kind: 'kicked' });
      kickTimer = setTimer(() => { kickTimer = null; close('kicked'); }, KICK_FLUSH_MS);
    },
    close,
  };
}
