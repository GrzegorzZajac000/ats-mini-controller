// One sharing session on the host: the signaling
// room, up to 10 guest peers, the password backoff, the control lease, the
// state fan-out from the radio's own status frames, TURN renewal, and Stop.
// Everything that touches React, the radio or the browser is injected, so the
// unit tests drive a whole session with fakes:
//   signalingFactory({ hostToken, onHello, onMessage, onStatus }) → createHostSignaling(…)
//   peerFactory(options) → createGuestPeer(…)
//   executor { tune(hz, mode), command(name), recall(slot) } → Promise<{ ok, reason? }>
//   radio { commands(), firmware(), bands, slots(), guestSlots()? }
//   (guestSlots: the list guests may be told now, or null while an empty one
//   would be a guess, e.g. a memory read still on its way; slots() without it)
// `now` is monotonic (lease, rate limit, backoff); `wallClock` is for "since".
// Forwarding is event-driven (status frames), never timer-driven: a hidden
// tab's timers are clamped to 1 s.
import { GUEST_ID_RE } from '../messages.js';
import { createLease } from '../lease.js';
import { MAX_GUESTS, PROTOCOL_VERSION, TURN_TTL_HOST } from '../protocol.js';
import { createTokenBucket } from '../tokenBucket.js';
import { createTuneQueue } from '../tuneQueue.js';
import { createAdmission } from './admission.js';
import { checkIntent } from './intents.js';
import { sessionMessage, slotsMessage, stateMessage } from './stateFrames.js';

// Renewal starts 30 min before the 1 h TTL, so the whole retry ladder below
// (5.5 + 10 + 13 min, then every 13 min) runs while the credentials in use
// still work.
export const TURN_RENEW_BEFORE_MS = 30 * 60 * 1000;
// The room mints host TURN credentials at most once per 5 minutes
// ('turn-refresh' earlier is answered with error 'turn-limit'), so retries
// start after that window and back off from there.
export const TURN_RETRY_MS = Object.freeze([330_000, 600_000, 780_000]);
export const SIGNALING_LOST_NOTICE_MS = 10_000;
export const PATH_POLL_MS = 5000;
export const STOP_FLUSH_MS = 250;
/**
 * Every `result.reason` a guest can receive: the bridge's own refusals, the
 * tune queue's `superseded`, and useTuning's outcomes. Anything else (an
 * executor that threw, the tune queue's err.message or 'failed') travels as
 * 'error': an exception's text never reaches a guest.
 */
export const RESULT_REASONS = Object.freeze([
  'control', 'rate', 'lease', 'slot', 'radio', 'range', 'command', 'superseded',
  'busy', 'not-ready', 'no-status', 'mode-unknown', 'out-of-range', 'partial', 'unverifiable', 'error',
]);
const resultReason = reason => (typeof reason === 'string' && RESULT_REASONS.includes(reason) ? reason : 'error');


// ── Inbound frames from the room (the DO → host side of signaling) ──
// The room is our own server, but its frames are still data from another
// party: each is checked field by field before any use, and dispatched by
// `switch`, never by indexing an object with a message-supplied string.
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOnly = (msg, keys) => Object.keys(msg).every(k => k === 't' || keys.includes(k));
const isStr = (v, max) => typeof v === 'string' && v.length <= max;
const MAX_SERVERS = 8;
// Used when the room's own list is unusable (the same list the room falls back to).
const STUN_FALLBACK = Object.freeze([Object.freeze({ urls: Object.freeze(['stun:stun.cloudflare.com:3478']) })]);

/**
 * The room's iceServers as plain { urls, username?, credential? } objects, or
 * null when nothing usable is left. Oversized lists are truncated (a longer
 * list from the room is not a reason to stop renewing); an entry that is not
 * an object, or whose strings are too long, is dropped.
 */
function cleanServers(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const s of list.slice(0, MAX_SERVERS)) {
    if (!isObj(s)) return null;
    const urls = (Array.isArray(s.urls) ? s.urls.slice(0, MAX_SERVERS) : [s.urls]).filter(u => isStr(u, 256) && u.length > 0);
    if (urls.length === 0) continue;
    if ((s.username !== undefined && !isStr(s.username, 512)) || (s.credential !== undefined && !isStr(s.credential, 512))) continue;
    out.push({ urls: Array.isArray(s.urls) ? urls : urls[0], ...(s.username !== undefined ? { username: s.username } : {}), ...(s.credential !== undefined ? { credential: s.credential } : {}) });
  }
  return out.length > 0 ? out : null;
}
const validGuestId = v => typeof v === 'string' && GUEST_ID_RE.test(v);

/** → the message when it is one the room really sends the host, else null. */
function inbound(msg) {
  if (!isObj(msg) || typeof msg.t !== 'string') return null;
  switch (msg.t) {
    case 'join': return hasOnly(msg, ['guestId', 'protocol']) && validGuestId(msg.guestId) && Number.isInteger(msg.protocol) ? msg : null;
    case 'from': return hasOnly(msg, ['guestId', 'payload']) && validGuestId(msg.guestId) && isObj(msg.payload) ? msg : null;
    case 'left': return hasOnly(msg, ['guestId']) && validGuestId(msg.guestId) ? msg : null;
    case 'turn': {
      if (!hasOnly(msg, ['iceServers', 'turnError'])) return null;
      if (msg.turnError !== undefined && msg.turnError !== null && !isStr(msg.turnError, 64)) return null;
      // A `turn` whose servers are unusable is still a reply: `iceServers: null`
      // makes the session keep its servers and retry.
      return { t: 'turn', iceServers: cleanServers(msg.iceServers), turnError: msg.turnError ?? null };
    }
    case 'error': return hasOnly(msg, ['code']) && isStr(msg.code, 64) ? msg : null;
    default: return null;
  }
}

export function createHostSession({
  roomId, password, hostToken, signalingFactory, peerFactory, executor, radio,
  track: initialTrack, stream, control: initialControl = false,
  now = () => performance.now(), wallClock = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout,
  onChange, onEvent,
}) {
  let phase = 'idle';
  let signaling = null;
  let signalingStatus = 'idle';
  let iceServers = [];
  let turn = 'ok';
  // TURN: every hello (claim and reclaim mint) and every turn-refresh is one
  // mint attempt. A failed one never replaces credentials that still work:
  // the last good list is kept until its own TTL runs out (monotonic clock),
  // and only then does the session fall back to STUN.
  let turnAttempts = 0; // mint attempts since the last good one
  let lastGood = null; // { servers, expiresAt }
  let refreshPending = false; // a turn-refresh went out and no reply came yet
  let control = Boolean(initialControl);
  let lockedOut = false;
  let radioLost = false;
  let audioLost = false;
  let track = initialTrack;
  let seq = 0;
  let labels = 0;
  let lastFrame = null;
  let lastHolder = null;
  const guests = new Map(); // guestId → { peer, label, since, connected, path, rttMs, bucket }
  const lease = createLease();
  const admission = createAdmission();
  const timers = { renew: null, lost: null, poll: null, expiry: null };
  let lostNotified = false;
  let ended = false; // the room expired or failed: announced once
  let stopPromise = null;
  // Tunes and slot recalls (a recall is a tune to a slot) share one queue, so
  // they never run side by side. One waiting there was authorised when it
  // arrived; it runs only if that is still true (Stop, control off, take
  // back, kick, radio lost).
  const tunes = createTuneQueue(intent => {
    if (phase !== 'sharing' || !control) return { ok: false, reason: 'control' };
    if (radioLost) return { ok: false, reason: 'radio' };
    if (lease.holder(now()) !== intent.guestId) return { ok: false, reason: 'lease' };
    return intent.slot ? executor.recall(intent.slot) : executor.tune(intent.hz, intent.mode);
  });

  const stopTimer = name => { if (timers[name] !== null) clearTimer(timers[name]); timers[name] = null; };
  const quietly = promise => { promise.catch(() => {}); };
  const connected = () => [...guests.values()].filter(g => g.connected);
  const holder = () => lease.holder(now());

  function snapshot() {
    const h = holder();
    return {
      phase, signaling: signalingStatus, turn, control, lockedOut, radioLost, audioLost,
      guests: connected().sort((a, b) => a.label - b.label).map(g => ({ guestId: g.peer.guestId, label: g.label, since: g.since, path: g.path, rttMs: g.rttMs, controlling: g.peer.guestId === h })),
    };
  }
  // The UI's callbacks: one that throws must not leave the session half
  // updated (a guest that left still listed, a Stop that never settles).
  const changed = () => { try { onChange?.(snapshot()); } catch (err) { globalThis.reportError?.(err); /* the UI's own error: made visible, not propagated */ } };
  const event = (type, extra = {}) => { try { onEvent?.({ type, ...extra }); } catch (err) { globalThis.reportError?.(err); /* the UI's own error */ } };
  const toAll = msg => { for (const g of connected()) g.peer.sendCtl(msg); };
  const guestSlots = () => (typeof radio.guestSlots === 'function' ? radio.guestSlots() : radio.slots());

  // The holder's "Guest N" travels as holderNumber while it fits the
  // message's 1–99 (a long session can number past 99; the guest then says
  // "another guest").
  function leaseMessage() {
    const h = holder();
    const n = h ? guests.get(h)?.label : undefined;
    return n && n <= 99 ? { t: 'lease', holder: h, holderNumber: n } : { t: 'lease', holder: h };
  }
  function syncLease() {
    const h = holder();
    if (h === lastHolder) return;
    lastHolder = h;
    toAll(leaseMessage());
    changed();
  }

  // ── TURN credentials: renewal (1 h TTL) and retry when unavailable ──
  const retryDelay = index => TURN_RETRY_MS[Math.min(Math.max(index, 0), TURN_RETRY_MS.length - 1)];
  const validTurn = () => (lastGood !== null && now() < lastGood.expiresAt ? lastGood : null);
  function armRenewal(delay) {
    if (phase === 'stopped') return;
    stopTimer('renew');
    timers.renew = setTimer(() => {
      timers.renew = null;
      if (phase === 'stopped') return;
      turnAttempts += 1;
      refreshPending = signaling?.send({ t: 'turn-refresh' }) === true;
      // Whatever happens to this request, the next attempt is already armed:
      // a reply (or a refusal) replaces it, silence does not stall renewal.
      armRenewal(retryDelay(turnAttempts - 1));
    }, delay);
  }
  /** The room minted: this list is used until its TTL ends, renewed TURN_RENEW_BEFORE_MS before that. */
  function turnMinted(servers) {
    lastGood = { servers, expiresAt: now() + TURN_TTL_HOST * 1000 };
    turnAttempts = 0;
    stopTimer('expiry');
    timers.expiry = setTimer(turnExpired, TURN_TTL_HOST * 1000);
    armRenewal(TURN_TTL_HOST * 1000 - TURN_RENEW_BEFORE_MS);
    quietly(switchServers(servers, 'ok'));
  }
  /**
   * A mint attempt failed (a STUN-only list with turnError, an unusable
   * reply, turn-limit): try again later, and fall back to `fallback` (STUN)
   * only when no good list is left.
   */
  function turnFailed(fallback = STUN_FALLBACK) {
    armRenewal(retryDelay(turnAttempts - 1));
    if (validTurn() || (turn === 'unavailable' && iceServers.length > 0)) return; // still working, or already on STUN
    quietly(switchServers(fallback, 'unavailable'));
  }
  function turnExpired() {
    timers.expiry = null;
    if (phase === 'stopped') return;
    lastGood = null;
    quietly(switchServers(STUN_FALLBACK, 'unavailable'));
  }
  async function switchServers(servers, nextTurn) {
    if (phase === 'stopped') return;
    iceServers = servers;
    const wasOk = turn === 'ok';
    turn = nextTurn;
    if (turn === 'unavailable' && wasOk) event('turnUnavailable');
    changed();
    // New credentials reach a relayed path only through an ICE restart;
    // the guest re-offers over `ctl` when asked.
    for (const g of connected()) {
      if (phase === 'stopped') return;
      g.peer.setIceServers(servers);
      if (turn !== 'ok') continue;
      let path = null;
      try { path = (await g.peer.path()).path; } catch { /* the peer closed meanwhile */ }
      if (path === 'relay') g.peer.requestRestart();
    }
  }

  // ── Signaling ──
  function onStatus({ status }) {
    if (phase === 'stopped') return;
    if (status === signalingStatus) return; // a repeat announces nothing again
    signalingStatus = status;
    if (status === 'reconnecting' && timers.lost === null && !lostNotified) {
      timers.lost = setTimer(() => { timers.lost = null; lostNotified = true; event('signalingLost'); }, SIGNALING_LOST_NOTICE_MS);
    }
    if (status === 'online') {
      stopTimer('lost');
      if (lostNotified) { lostNotified = false; event('signalingBack'); }
    }
    if ((status === 'expired' || status === 'failed') && phase === 'sharing' && !ended) {
      ended = true;
      stopTimer('lost');
      stopTimer('renew');
      stopTimer('expiry');
      for (const g of [...guests.values()]) if (!g.connected) g.peer.close('stopped');
      event('expired');
    }
    changed();
  }

  function onHello(hello) {
    if (phase === 'stopped') return;
    if (!hello.first && hello.versionChanged) event('deploy');
    // Every hello is a mint of its own (claim and reclaim mint host TURN); a
    // refresh still waiting on the previous socket will get no reply.
    refreshPending = false;
    const servers = cleanServers(hello.iceServers);
    if (servers && !hello.turnError) { turnMinted(servers); return; }
    turnAttempts += 1;
    turnFailed(servers ?? STUN_FALLBACK);
  }

  function reject(guestId, reason, retryAfter) {
    signaling.send({ t: 'reject', guestId, reason, ...(retryAfter ? { retryAfter } : {}) });
  }

  function onJoin({ guestId, protocol }) {
    if (phase !== 'sharing' || guests.has(guestId)) return;
    if (protocol !== PROTOCOL_VERSION) { reject(guestId, 'protocol'); return; }
    const gate = admission.check(now());
    if (!gate.ok) { reject(guestId, gate.reason, gate.retryAfter); return; }
    if (guests.size >= MAX_GUESTS) { reject(guestId, 'full', 30); return; }
    const entry = { kicked: false, peer: null, label: 0, since: null, connected: false, path: null, rttMs: null, bucket: createTokenBucket() };
    entry.peer = peerFactory({
      guestId, password, roomId, iceServers, track, stream,
      sendSignal: payload => signaling.send({ t: 'to', guestId, payload }),
      onVerdict: verdict => {
        if (verdict.ok) { admission.succeed(); signaling.send({ t: 'admit', guestId }); return; }
        const failed = admission.fail(now());
        reject(guestId, 'password', failed.retryAfter);
        if (failed.locked && !lockedOut) { lockedOut = true; event('lockedOut'); changed(); }
      },
      onOpen: () => {
        if (phase !== 'sharing') return;
        labels += 1;
        Object.assign(entry, { connected: true, label: labels, since: wallClock() });
        const peer = entry.peer;
        peer.sendCtl(sessionMessage({ firmware: radio.firmware(), control, commands: radio.commands(), bands: radio.bands }));
        peer.sendCtl(leaseMessage());
        if (radioLost) peer.sendCtl({ t: 'notice', kind: 'radioLost' });
        if (audioLost) peer.sendCtl({ t: 'notice', kind: 'audioLost' });
        const first = lastFrame && !radioLost ? stateMessage(lastFrame, seq + 1) : null;
        if (first) { seq += 1; peer.sendState(first); }
        event('guestJoined', { label: entry.label });
        // After the event: the host starts the join's memory read there, and an empty
        // list waiting on that read is not told to this guest as "none".
        const slots = control ? guestSlots() : null;
        if (slots) peer.sendCtl(slotsMessage(slots));
        pollPaths();
        changed();
      },
      onIntent: msg => guarded(entry, msg),
      onClosed: reason => {
        guests.delete(guestId);
        if (entry.connected) {
          if (holder() === guestId) lease.revoke();
          if (phase !== 'stopped') syncLease();
          // A kicked guest may close ctl itself during the kick's flush: it was still kicked.
          if (phase !== 'stopped') event('guestLeft', { label: entry.label, reason: entry.kicked ? 'kicked' : reason });
        }
        changed();
      },
    });
    guests.set(guestId, entry);
    entry.peer.start();
  }

  function onMessage(raw) {
    if (phase === 'stopped') return;
    const msg = inbound(raw);
    if (!msg) return;
    switch (msg.t) {
      case 'join': onJoin(msg); break;
      case 'from': guests.get(msg.guestId)?.peer.handleSignal(msg.payload); break;
      case 'left': guests.get(msg.guestId)?.peer.signalClosed(); break;
      // The room sends these only in reply to a turn-refresh: one that comes
      // unasked moves nothing (it must not pull a renewal hours forward).
      case 'turn':
        if (!refreshPending) break;
        refreshPending = false;
        if (msg.iceServers && !msg.turnError) turnMinted(msg.iceServers);
        else turnFailed(msg.iceServers ?? STUN_FALLBACK); // unusable reply: keep what works, try again later
        break;
      // Asked again too soon: the room did not mint; try after its window.
      case 'error':
        if (msg.code === 'turn-limit' && refreshPending) { refreshPending = false; turnFailed(); }
        break;
      default: break;
    }
  }

  // ── Intents ──
  // A throwing callback or radio accessor ends in a refusal, never in an
  // unhandled rejection.
  async function guarded(entry, msg) {
    try { await onIntent(entry, msg); } catch {
      try { if (msg.t !== 'release') entry.peer.sendCtl({ t: 'result', id: msg.id, ok: false, reason: 'error' }); } catch { /* peer gone */ }
    }
  }
  async function onIntent(entry, msg) {
    const guestId = entry.peer.guestId;
    if (!entry.connected || phase !== 'sharing') return;
    if (entry.kicked) { if (msg.t !== 'release') entry.peer.sendCtl({ t: 'result', id: msg.id, ok: false, reason: 'lease' }); return; }
    const reply = (ok, reason) => entry.peer.sendCtl(ok ? { t: 'result', id: msg.id, ok: true } : { t: 'result', id: msg.id, ok: false, reason: resultReason(reason) });
    // No radio, nothing to control: refused before it could take the lease.
    if (msg.t !== 'release' && control && radioLost) { reply(false, 'radio'); return; }
    const r = checkIntent(msg, { guestId, now: now(), control, lease, bucket: entry.bucket, commands: radio.commands(), bands: radio.bands, slots: radio.slots() });
    if (msg.t === 'release') { syncLease(); return; }
    if (!r.ok) {
      if (r.invalid) entry.peer.invalid();
      reply(false, r.reason);
      return;
    }
    syncLease();
    let result;
    try {
      if (r.action.kind === 'tune') result = await tunes.push({ guestId, hz: r.action.hz, mode: r.action.mode });
      else if (r.action.kind === 'recall') result = await tunes.push({ guestId, slot: r.action.slot });
      else result = await executor.command(r.action.name);
    } catch (err) {
      result = { ok: false, reason: err?.message ?? 'error' };
    }
    reply(Boolean(result?.ok), result?.reason);
  }

  function pollPaths() {
    if (timers.poll !== null || phase !== 'sharing') return;
    timers.poll = setTimer(async () => {
      timers.poll = null;
      const list = connected();
      if (list.length === 0) return;
      let moved = false;
      await Promise.all(list.map(async g => {
        try {
          const p = await g.peer.path();
          if (p.path !== g.path || p.rttMs !== g.rttMs) { g.path = p.path; g.rttMs = p.rttMs; moved = true; }
        } catch { /* the peer closed meanwhile */ }
      }));
      if (phase !== 'sharing') return; // stopped while the stats were read
      if (moved) changed();
      pollPaths();
    }, PATH_POLL_MS);
  }

  return {
    /** Opens the room; { ok: true } once the server said hello. */
    async start() {
      if (phase !== 'idle') return { ok: false, reason: 'started' };
      phase = 'starting';
      signaling = signalingFactory({ hostToken, onHello, onMessage, onStatus });
      const result = await signaling.start();
      if (phase !== 'starting') return { ok: false, reason: 'stopped' };
      phase = result.ok ? 'sharing' : 'idle';
      changed();
      return result;
    },
    /** "Guests can control the radio". Off takes the lease back and withdraws the slots. */
    setControl(on) {
      if (control === Boolean(on)) return;
      control = Boolean(on);
      if (!control) { holder(); lease.revoke(); }
      toAll({ t: 'notice', kind: control ? 'controlOn' : 'controlOff' });
      const slots = control ? guestSlots() : [];
      if (slots) toAll(slotsMessage(slots)); // null: the host sends them once its memory read is in
      syncLease();
      changed();
    },
    /** "Take control back": returns the guest id that lost it, or null. */
    takeControlBack() {
      holder();
      const was = lease.revoke();
      syncLease();
      return was;
    },
    kick(guestId) {
      const entry = guests.get(guestId);
      if (!entry) return;
      // The peer closes after a flush delay: until then nothing it sends counts.
      entry.kicked = true;
      if (holder() === guestId) { lease.revoke(); syncLease(); }
      entry.peer.kick();
    },
    /** Every status frame from the radio (EventBus `serialLog`). */
    statusFrame(status) {
      lastFrame = status;
      if (phase !== 'sharing') return;
      syncLease();
      if (radioLost) return;
      const msg = stateMessage(status, seq + 1);
      if (!msg) return;
      seq += 1;
      for (const g of connected()) g.peer.sendState(msg);
    },
    slotsChanged(slots) { if (control && phase === 'sharing') toAll(slotsMessage(slots)); },
    radioLost() { if (radioLost) return; radioLost = true; toAll({ t: 'notice', kind: 'radioLost' }); changed(); },
    /** Call after the volume is back at the shared level. */
    radioBack() { if (!radioLost) return; radioLost = false; toAll({ t: 'notice', kind: 'radioBack' }); changed(); },
    audioLost() { if (audioLost) return; audioLost = true; toAll({ t: 'notice', kind: 'audioLost' }); event('audioLost'); changed(); },
    /** A new capture track (the host picked an input again): no guest is dropped. */
    async replaceTrack(next) {
      track = next;
      await Promise.all([...guests.values()].map(g => g.peer.replaceTrack(next)));
      if (audioLost) { audioLost = false; toAll({ t: 'notice', kind: 'audioBack' }); changed(); }
    },
    /** The tab is going away (pagehide after beforeunload): tell guests at once, best effort. */
    notifyStopping() { if (phase === 'sharing') toAll({ t: 'notice', kind: 'stopping' }); },
    /** "Stop sharing": tells every guest, gives the notice time to leave, closes the room. */
    stop() {
      if (stopPromise) return stopPromise;
      const wasSharing = phase === 'sharing';
      phase = 'stopped';
      Object.keys(timers).forEach(stopTimer);
      if (wasSharing) { try { toAll({ t: 'notice', kind: 'stopping' }); } catch { /* closing anyway */ } }
      stopPromise = new Promise(resolve => {
        setTimer(() => {
          // Whatever throws here, the room is closed (its TURN revoked) and Stop settles.
          try {
            for (const g of [...guests.values()]) {
              try { g.peer.close('stopped'); } catch { /* closing anyway */ }
            }
            guests.clear();
            try { signaling?.close(); } catch { /* gone */ }
            event('stopped');
            changed();
          } finally { resolve(); }
        }, wasSharing ? STOP_FLUSH_MS : 0);
      });
      return stopPromise;
    },
    snapshot,
  };
}
