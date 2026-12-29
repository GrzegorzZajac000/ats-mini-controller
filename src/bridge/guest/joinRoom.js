// One join attempt of the guest (steps 2–5): the guest is the
// CPace responder and the WebRTC offerer.
//
//   join → hello → cpace1 {sid, yHost} → respond() → offer (STUN only) →
//   cpace2 {yGuest, sdp, mac} → trickle `cand` both ways → cpace3 {sdp, mac}
//   verified with the host key BEFORE the answer is applied → ICE + both
//   DataChannels open → close the WebSocket (1000).
//
// If ICE fails (or does not connect in time), the admitted guest asks the DO
// for its own TURN credentials and restarts with a MAC'd re-offer through the
// DO (`reoffer`/`reanswer`). The host answers a room re-offer while the join
// is still connecting, whatever its own ICE state (the two ICE agents fail
// independently), at most twice per join; this attempt sends one. A join
// whose ICE failed on the host ends once the room says this attempt's socket
// closed, so the re-offer goes over that socket; one the room closed
// meanwhile makes the attempt `dropped`. Every MAC is bound to its message
// type (MAC_LABEL_*), and the re-offer is an iceRestart offer: its fresh
// ufrag is what tells the host it is not a replay.
// Every run starts from a fresh respond(): nothing from an earlier attempt is
// reused. Any failure closes what was opened and throws a JoinError.
import {
  CPaceError, MAC_LABEL_CPACE2, MAC_LABEL_CPACE3, MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, confirmationKeys, respond,
} from '../cpace.js';
import { toBase64url } from '../bytes.js';
import { HANDSHAKE_TIMEOUT_MS, PROTOCOL_VERSION, TURN_TTL_GUEST, isRoomId } from '../protocol.js';
import { createCandidateBatcher, createChannels, decodeCandidates, iceUfrag, rtcConfig, sdpMac, verifySdpMac } from '../rtc.js';
import { readCpace1, readSdpPayload } from './frames.js';
import { JoinError, bridgeSocketUrl, guestIceServers, openSignal } from './signal.js';

/** Per signaling step. The DO drops an unfinished handshake once it is 20 s old, but lazily (on the next join or an alarm), so the guest times each step itself. */
export const STEP_TIMEOUT_MS = HANDSHAKE_TIMEOUT_MS + 5000;
/** ICE + DataChannels after the answer; from LTE the host relay path took a few seconds. */
export const CONNECT_TIMEOUT_MS = 15000;
/** The DO allows a guest socket 5 frames/s (burst 50): candidates go in batches at most 4 times a second. */
export const CANDIDATE_BATCH_MS = 250;

/** Rejects with JoinError(kind) when `promise` has not settled after `ms`. */
function withTimeout(promise, ms, kind) {
  let timer = null;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new JoinError(kind)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Remote candidates wait until the matching remote description is applied. */
function remoteCandidates(pc) {
  let ready = false;
  const early = [];
  const add = c => { pc.addIceCandidate(c).catch(() => { /* a stale or foreign candidate only fails its own checks */ }); };
  return {
    add(list) {
      if (!list) return;
      if (ready) list.forEach(add);
      else early.push(...list);
    },
    hold() { ready = false; },
    release() { ready = true; early.splice(0).forEach(add); },
  };
}

/**
 * True once the peer connection is connected and both DataChannels are open.
 * `failFast: false` after an ICE restart: the state still reads `failed`
 * until the new checks begin, so only the timeout may end that wait.
 */
export function waitConnected(pc, channels, ms, { failFast = true, signal } = {}) {
  return new Promise(resolve => {
    let timer = null;
    const events = [[pc, 'connectionstatechange'], [channels.state, 'open'], [channels.ctl, 'open']];
    const done = ok => {
      clearTimeout(timer);
      for (const [target, name] of events) target.removeEventListener(name, check);
      signal?.removeEventListener('abort', stop);
      resolve(ok);
    };
    function check() {
      const state = pc.connectionState ?? pc.iceConnectionState;
      if (state === 'closed' || (failFast && state === 'failed')) done(false);
      else if (state === 'connected' && channels.state.readyState === 'open' && channels.ctl.readyState === 'open') done(true);
    }
    const stop = () => done(false);
    timer = setTimeout(stop, ms);
    signal?.addEventListener('abort', stop, { once: true });
    for (const [target, name] of events) target.addEventListener(name, check);
    check();
  });
}

/**
 * → { pc, channels, guestId, keys, transcript, ownTurn: { expiresAt } | null,
 *     takeEarly() → { ctl: string[], state: string[] } }
 * takeEarly() hands over the DataChannel messages that arrived before the
 * caller attached its own listeners, and stops collecting.
 * onStep('server' | 'password' | 'radio'); onTrack(MediaStream).
 * deps (tests and the e2e suite): WebSocketImpl, PeerConnectionImpl, url, iceServers,
 * stepMs, connectMs, now.
 */
export async function joinRoom({ roomId, password, onStep = () => {}, onTrack = () => {}, signal: abort, deps = {} }) {
  const {
    WebSocketImpl = globalThis.WebSocket,
    PeerConnectionImpl = globalThis.RTCPeerConnection,
    url: urlOverride,
    iceServers = guestIceServers(),
    stepMs = STEP_TIMEOUT_MS,
    connectMs = CONNECT_TIMEOUT_MS,
    now = Date.now,
  } = deps;
  if (abort?.aborted) throw new JoinError('cancelled');
  if (!isRoomId(roomId)) throw new JoinError('failed');

  let socket = null;
  let pc = null;
  let batcher = null;
  let live = true;
  const attempt = new AbortController();
  const onAbort = () => { socket?.fail(new JoinError('cancelled')); rejectCancelled(new JoinError('cancelled')); };
  let rejectCancelled = () => {};
  const cancelled = new Promise((_, reject) => { rejectCancelled = reject; });
  cancelled.catch(() => {});
  abort?.addEventListener('abort', onAbort, { once: true });
  // A terminal frame (ended, host-offline, rejected) or a cancel ends any wait, the connect wait included.
  const step = promise => Promise.race([promise, cancelled, socket.terminal]);

  try {
    try {
      socket = openSignal(new WebSocketImpl(urlOverride ?? bridgeSocketUrl(roomId)));
    } catch (cause) {
      throw new JoinError('server', { cause });
    }
    onStep('server');
    await step(withTimeout(socket.ready, stepMs, 'server'));
    socket.send({ t: 'join', protocol: PROTOCOL_VERSION });
    const hello = await step(socket.next('hello', stepMs));

    onStep('password');
    const c1 = readCpace1((await step(socket.next('payload:cpace1', stepMs))).payload);
    if (!c1) throw new JoinError('auth');
    const { yGuest, isk } = respond({ password, roomId, sid: c1.sid, yHost: c1.yHost });
    const keys = confirmationKeys(isk);
    const transcript = { sid: c1.sid, yHost: c1.yHost, yGuest };

    pc = new PeerConnectionImpl(rtcConfig(iceServers));
    const channels = createChannels(pc);
    const early = { ctl: [], state: [] };
    const keepCtl = event => early.ctl.push(event.data);
    const keepState = event => early.state.push(event.data);
    channels.ctl.addEventListener('message', keepCtl);
    channels.state.addEventListener('message', keepState);
    const takeEarly = () => {
      channels.ctl.removeEventListener('message', keepCtl);
      channels.state.removeEventListener('message', keepState);
      return { ctl: early.ctl.splice(0), state: early.state.splice(0) };
    };
    pc.addTransceiver('audio', { direction: 'recvonly' });
    pc.ontrack = event => onTrack(event.streams?.[0] ?? new MediaStream([event.track]));
    const remote = remoteCandidates(pc);
    socket.onCandidates(payload => remote.add(decodeCandidates(payload)));
    batcher = createCandidateBatcher({ send: payload => { if (live) socket.send({ t: 'to-host', payload }); }, delayMs: CANDIDATE_BATCH_MS });
    pc.onicecandidate = event => { if (event.candidate) batcher.add(event.candidate); else batcher.flush(); };

    const offer = await step(pc.createOffer());
    await step(pc.setLocalDescription(offer));
    socket.send({ t: 'to-host', payload: { t: 'cpace2', yGuest: toBase64url(yGuest), sdp: offer.sdp, mac: sdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, offer.sdp) } });

    const answer = readSdpPayload((await step(socket.next('payload:cpace3', stepMs))).payload);
    if (!answer || !verifySdpMac(keys.hostKey, MAC_LABEL_CPACE3, transcript, answer.sdp, answer.mac)) throw new JoinError('auth');
    onStep('radio');
    await step(pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp }));
    remote.release();

    let ownTurn = null;
    if (!(await step(waitConnected(pc, channels, connectMs, { signal: attempt.signal })))) {
      // ICE failed with STUN and the host's relay: the guest's own TURN,
      // then a MAC'd ICE restart through the DO.
      // The host waits for it only while this socket is open: a closed one
      // means a new join (one `turn` per socket; the room allows two).
      socket.send({ t: 'turn' });
      const turn = await step(socket.next('turn', stepMs));
      if (turn.turnError || !turn.iceServers.some(s => [].concat(s.urls).some(u => u.startsWith('turn')))) throw new JoinError('failed');
      ownTurn = { expiresAt: now() + TURN_TTL_GUEST * 1000 };
      pc.setConfiguration({ ...pc.getConfiguration(), iceServers: [...iceServers, ...turn.iceServers] });
      remote.hold();
      // iceRestart: a fresh ufrag, without which the host takes it for a replay.
      const reoffer = await step(pc.createOffer({ iceRestart: true }));
      const fresh = iceUfrag(reoffer.sdp);
      if (fresh === null || fresh === iceUfrag(offer.sdp)) throw new JoinError('failed');
      await step(pc.setLocalDescription(reoffer));
      socket.send({ t: 'to-host', payload: { t: 'reoffer', sdp: reoffer.sdp, mac: sdpMac(keys.guestKey, MAC_LABEL_REOFFER, transcript, reoffer.sdp) } });
      const reanswer = readSdpPayload((await step(socket.next('payload:reanswer', stepMs))).payload);
      if (!reanswer || !verifySdpMac(keys.hostKey, MAC_LABEL_REANSWER, transcript, reanswer.sdp, reanswer.mac)) throw new JoinError('auth');
      await step(pc.setRemoteDescription({ type: 'answer', sdp: reanswer.sdp }));
      remote.release();
      if (!(await step(waitConnected(pc, channels, connectMs, { failFast: false, signal: attempt.signal })))) throw new JoinError('failed');
    }

    batcher.close();
    abort?.removeEventListener('abort', onAbort);
    socket.close(1000, 'connected');
    return { pc, channels, guestId: hello.guestId, keys, transcript, ownTurn, takeEarly };
  } catch (error) {
    live = false; // pending candidates are dropped, not flushed through the room
    attempt.abort();
    abort?.removeEventListener('abort', onAbort);
    batcher?.close();
    socket?.close(1000, 'failed');
    pc?.close();
    if (error instanceof JoinError) throw error;
    throw new JoinError(error instanceof CPaceError ? 'auth' : 'failed', { cause: error });
  }
}
