// The guest's live peer connection after the join: what the stats say about
// the path, when to give it up, and the ICE restart the host asks for when
// it renews its TURN credentials.
import { MAC_LABEL_REANSWER, MAC_LABEL_REOFFER } from '../cpace.js';
import { iceUfrag, sdpMac, verifySdpMac, waitForGathering } from '../rtc.js';

/** Non-trickle wait for a restart over the DataChannel; the spike's gathering cap. */
export const GATHER_CAP_MS = 5000;
/** A network change this recent explains an ICE `disconnected`. */
export const NETWORK_WINDOW_MS = 30000;

/**
 * → { path: 'direct' | 'relay' | null, ownRelay, rttMs, jitterMs, delayMs, jb }
 * The delay is rtt/2 plus the jitter buffer: the spike's one-way estimate.
 * `previous` (the last result) turns the jitter buffer counters into a
 * per-interval figure. null when getStats fails.
 */
export async function readLinkStats(pc, previous = null) {
  let stats;
  try { stats = await pc.getStats(); } catch { return null; }
  let pair = null;
  let inbound = null;
  stats.forEach(s => {
    if (s.type === 'transport' && s.selectedCandidatePairId) pair = stats.get(s.selectedCandidatePairId) ?? pair;
    if (s.type === 'inbound-rtp' && s.kind === 'audio') inbound = s;
  });
  if (!pair) {
    stats.forEach(s => {
      if (s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))) pair = s;
    });
  }
  const local = pair ? stats.get(pair.localCandidateId) : null;
  const remote = pair ? stats.get(pair.remoteCandidateId) : null;
  const rttMs = Number.isFinite(pair?.currentRoundTripTime) ? Math.round(pair.currentRoundTripTime * 1000) : null;
  const jb = { delay: inbound?.jitterBufferDelay ?? 0, emitted: inbound?.jitterBufferEmittedCount ?? 0 };
  const emitted = jb.emitted - (previous?.jb.emitted ?? 0);
  const jitterMs = emitted > 0 ? Math.round(((jb.delay - (previous?.jb.delay ?? 0)) / emitted) * 1000) : (previous?.jitterMs ?? null);
  return {
    path: pair ? (local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay' : 'direct') : null,
    ownRelay: local?.candidateType === 'relay',
    rttMs,
    jitterMs,
    delayMs: rttMs !== null && jitterMs !== null ? Math.round(rttMs / 2 + jitterMs) : null,
    jb,
  };
}

/**
 * Calls onLost(reason) once when the path is gone:
 *   'failed'   the peer connection failed
 *   'network'  ICE disconnected and the device changed networks (online /
 *              offline, or navigator.connection `change` on Android): a
 *              Wi-Fi ↔ LTE switch never recovers by itself (measured)
 *   'closed'   the `ctl` channel closed under us (the host's page went away)
 * A plain `disconnected` is left to recover. Returns dispose().
 */
export function watchLink({ pc, channels, onLost, win = globalThis.window, nav = globalThis.navigator, now = Date.now }) {
  let done = false;
  let networkAt = -Infinity;
  const lose = reason => {
    if (done) return;
    done = true;
    dispose();
    onLost(reason);
  };
  const disconnected = () => (pc.iceConnectionState === 'disconnected' || pc.connectionState === 'disconnected');
  const onState = () => {
    if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') lose('failed');
    else if (disconnected() && now() - networkAt < NETWORK_WINDOW_MS) lose('network');
  };
  const onNetwork = () => {
    networkAt = now();
    if (disconnected()) lose('network');
  };
  const onClose = () => lose('closed');
  const connection = nav?.connection;
  // `change` also fires for a new effectiveType or rtt on the same network:
  // only a different connection type is a switch (iOS has none; a missing or
  // 'unknown' type is ignored, `online` / `offline` still count).
  const knownType = type => (typeof type === 'string' && type !== 'unknown' ? type : null);
  let lastType = knownType(connection?.type);
  const onConnectionChange = () => {
    const type = knownType(connection?.type);
    if (type === null) return;
    const switched = lastType !== null && type !== lastType;
    lastType = type;
    if (switched) onNetwork();
  };
  pc.addEventListener('connectionstatechange', onState);
  pc.addEventListener('iceconnectionstatechange', onState);
  channels.ctl.addEventListener('close', onClose);
  win?.addEventListener('online', onNetwork);
  win?.addEventListener('offline', onNetwork);
  connection?.addEventListener?.('change', onConnectionChange);
  // Something that already happened sends no event: look once now.
  if (pc.connectionState === 'failed' || pc.iceConnectionState === 'failed') lose('failed');
  else if (channels.ctl.readyState === 'closing' || channels.ctl.readyState === 'closed') lose('closed');
  function dispose() {
    done = true;
    pc.removeEventListener('connectionstatechange', onState);
    pc.removeEventListener('iceconnectionstatechange', onState);
    channels.ctl.removeEventListener('close', onClose);
    win?.removeEventListener('online', onNetwork);
    win?.removeEventListener('offline', onNetwork);
    connection?.removeEventListener?.('change', onConnectionChange);
  }
  return dispose;
}

/**
 * ICE restart while the path is alive, over the `ctl` channel (the host
 * renewed its TURN credentials): a MAC'd re-offer, the host's MAC'd
 * re-answer. The offer is an iceRestart offer, so it carries a fresh ufrag
 * (the host refuses one whose ufrag is in use: a replay). No trickle on this
 * channel, so the offer waits for gathering (at most GATHER_CAP_MS) and
 * carries its candidates; right after a restart's setLocalDescription the
 * browser may still say 'complete', which the host's waitForGathering does not
 * trust (afterRestart). send(msg) → boolean;
 * nextReanswer() → Promise<{ sdp, mac } | null>. Resolves true when applied.
 */
export async function restartIceOverCtl({ pc, send, nextReanswer, keys, transcript, gatherMs = GATHER_CAP_MS }) {
  try {
    const current = iceUfrag(pc.localDescription?.sdp ?? '');
    const offer = await pc.createOffer({ iceRestart: true });
    // The host counts an offer without a fresh ufrag as invalid (a replay):
    // never apply or send one (nothing is set yet, so there is nothing to roll back).
    const fresh = iceUfrag(offer.sdp);
    if (fresh === null || fresh === current) return false;
    await pc.setLocalDescription(offer);
    await waitForGathering(pc, gatherMs, { afterRestart: true });
    // The connection went away while gathering: never MAC and send for a dead
    // pc (its re-offer could land on a newer link's ctl).
    if (pc.connectionState === 'closed' || pc.signalingState === 'closed') return false;
    const sdp = pc.localDescription?.sdp ?? offer.sdp;
    const answer = send({ t: 'reoffer', sdp, mac: sdpMac(keys.guestKey, MAC_LABEL_REOFFER, transcript, sdp) }) ? await nextReanswer() : null;
    if (answer && verifySdpMac(keys.hostKey, MAC_LABEL_REANSWER, transcript, answer.sdp, answer.mac)) {
      await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      return true;
    }
  } catch {
    // fall through to the rollback
  }
  // Back to the last stable description, so the old path keeps playing and
  // a later restart can start clean.
  if (pc.signalingState === 'have-local-offer') await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
  return false;
}
