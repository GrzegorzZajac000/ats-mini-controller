// The signaling room as a pure state machine. The BridgeRoom
// Durable Object wraps it; the Playwright relay runs the same code, so tests
// and production cannot drift. Every call returns a list of effects for the
// wrapper to perform; nothing here touches a socket, storage or the network.
//
// Effects:
//   { type: 'send', to, msg }            JSON message to one socket
//   { type: 'hello', to, role, guestId } wrapper sends hello (+ TURN for the host)
//   { type: 'turn', to, role }           wrapper mints TURN credentials and sends them
//   { type: 'close', to, code, reason }
//   { type: 'attach', to, attachment }   per-socket state that survives hibernation
//   { type: 'persist', state }           room state that survives eviction
//   { type: 'wipe' }                     room deleted
//   { type: 'setAlarm', at } / { type: 'deleteAlarm' }
//   { type: 'revokeTurn' }
//
// The host's `left {guestId}` means "that guest's signaling socket closed", NOT
// "the guest left the session": every guest closes its WebSocket as soon as its
// peer connection is up, so each connected guest
// produces one `left` right after it connects. The host must keep that guest's
// peer session; only the peer connection itself says when a guest is gone.
//
// One-session links: ending a room (Stop, or the grace period running out)
// wipes it and then leaves a tombstone { closed: true, endedAt } with an alarm
// at endedAt + ROOM_TOMBSTONE_MS. Until that alarm wipes it, claim and reclaim
// get room-gone and join gets ended, even on a core rebuilt after an eviction.
//
// Hibernation: every socket's state lives in its attachment (the `attach` effect):
// { id, role, guestId, admitted, claimed, joinedAt, dropped, turns }. After an
// eviction pass the surviving sockets as `sockets`, and give closed() the closing
// socket's attachment (workerd omits a disconnecting socket from getWebSockets()).
// Relative imports only (worker.ts loads this file).
import { validateSignal } from '../messages.js';
import { createTokenBucket } from '../tokenBucket.js';
import { HANDSHAKE_TIMEOUT_MS, HOST_GRACE_MS, JOINS_PER_MINUTE, MAX_GUESTS, MAX_INVALID_MESSAGES } from '../protocol.js';

export const CLOSE = Object.freeze({ NORMAL: 1000, REPLACED: 4000, TAKEN: 4001, ENDED: 4002, INVALID: 4003, TIMEOUT: 4004, HOST_OFFLINE: 4005, REJECTED: 4006, BUDGET: 4007 });
// Per-socket frame budgets (token buckets, so a long legitimate session is never cut off).
export const HOST_FRAMES_PER_SECOND = 20;
export const HOST_FRAME_BURST = 500;
export const GUEST_FRAMES_PER_SECOND = 5;
export const GUEST_FRAME_BURST = 50;
export const TURN_REQUESTS_PER_GUEST = 2;
export const HOST_TURN_REFRESH_INTERVAL_MS = 5 * 60 * 1000;
/** How long an ended room's tombstone keeps its id from being claimed again. */
export const ROOM_TOMBSTONE_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_HASH_RE = /^[0-9a-f]{64}$/;
// What an ended room still answers: claim/reclaim get room-gone, join gets ended.
const ENDED_ROOM_FRAMES = new Set(['claim', 'reclaim', 'join']);

export function createRoomCore({ stored, sockets = [], now = () => Date.now(), randomId }) {
  // Stored (survives hibernation): tokenHash, hostGoneAt, closed, lastHostTurn (last TURN mint for the host,
  // stamped on claim/reclaim and on each refresh), awayDrops (guestIds dropped while the host was away).
  // A tombstone stores only { closed: true, endedAt }; endedAt lives outside `state` so a live room's persist keeps its shape.
  const state = { tokenHash: stored?.tokenHash ?? null, hostGoneAt: stored?.hostGoneAt ?? null, closed: stored?.closed ?? false, lastHostTurn: stored?.lastHostTurn ?? null, awayDrops: [...(stored?.awayDrops ?? [])] };
  let endedAt = Number.isFinite(stored?.endedAt) ? stored.endedAt : null;
  const entry = a => ({
    role: a.role, guestId: a.guestId ?? null, admitted: !!a.admitted, claimed: !!a.claimed, dropped: !!a.dropped,
    joinedAt: a.joinedAt ?? (a.guestId ? now() : null), turns: a.turns ?? 0, invalid: 0,
    bucket: createTokenBucket(a.role === 'host' ? { ratePerSecond: HOST_FRAMES_PER_SECOND, burst: HOST_FRAME_BURST } : { ratePerSecond: GUEST_FRAMES_PER_SECOND, burst: GUEST_FRAME_BURST }),
  });
  const socks = new Map(sockets.map(s => [s.id, entry(s)]));
  let joins = [];
  const closedIds = new Set(); // sockets whose close was already handled (webSocketClose + webSocketError both call closed())

  const attachment = id => { const s = socks.get(id); return { id, role: s.role, guestId: s.guestId, admitted: s.admitted, claimed: s.claimed, joinedAt: s.joinedAt, dropped: s.dropped, turns: s.turns }; };
  const live = s => s.role === 'guest' && s.guestId && !s.dropped;
  // The one guest still in its handshake: the newest unadmitted, undropped one.
  const pendingGuest = () => {
    let best = null;
    for (const [id, s] of socks) if (live(s) && !s.admitted && (!best || s.joinedAt >= best.s.joinedAt)) best = { id, s };
    return best;
  };
  // Drops every unadmitted guest whose handshake is older than the timeout.
  const dropStale = t => {
    const fx = [];
    const host = hostId();
    for (const [id, s] of socks) {
      if (!live(s) || s.admitted || t - s.joinedAt < HANDSHAKE_TIMEOUT_MS) continue;
      s.dropped = true;
      fx.push({ type: 'attach', to: id, attachment: attachment(id) }, closeFx(id, CLOSE.TIMEOUT, 'timeout'));
      if (host) fx.push({ type: 'send', to: host, msg: { t: 'left', guestId: s.guestId } });
    }
    return fx;
  };
  // A claimed room with no host socket and no grace running (e.g. the drop was missed across an eviction).
  const heal = () => {
    if (!state.tokenHash || state.closed || hostId() || state.hostGoneAt !== null) return [];
    state.hostGoneAt = now();
    return [persist(), { type: 'setAlarm', at: state.hostGoneAt + HOST_GRACE_MS }];
  };
  const persist = () => ({ type: 'persist', state: { ...state, awayDrops: [...state.awayDrops] } });
  const hostId = () => [...socks].find(([, s]) => s.role === 'host' && s.claimed)?.[0] ?? null;
  const guestSocket = guestId => [...socks].find(([, s]) => s.role === 'guest' && s.guestId === guestId && !s.dropped)?.[0] ?? null;
  const closeFx = (to, code, reason) => ({ type: 'close', to, code, reason });
  /** extra: effects to run with the guests' closes, before the storage is touched. */
  const endAll = (extra = []) => {
    const fx = [{ type: 'revokeTurn' }];
    for (const [id, s] of socks) if (s.role === 'guest') fx.push({ type: 'send', to: id, msg: { t: 'ended' } }, closeFx(id, CLOSE.ENDED, 'ended'));
    fx.push(...extra);
    state.tokenHash = null; state.hostGoneAt = null; state.closed = true; state.lastHostTurn = null; state.awayDrops = [];
    endedAt = now();
    // The wipe deletes TURN usernames and the room. The tombstone and its alarm must come AFTER it:
    // from compatibility date 2026-02-24 storage.deleteAll() also deletes the alarm (Cloudflare SQLite storage API docs).
    fx.push({ type: 'deleteAlarm' }, { type: 'wipe' }, { type: 'persist', state: { closed: true, endedAt } }, { type: 'setAlarm', at: endedAt + ROOM_TOMBSTONE_MS });
    return fx;
  };

  function claim(id, tokenHash, isReclaim) {
    // Already the claimed host: another claim would mint TURN and write storage on every frame.
    if (socks.get(id).claimed) return invalid(id);
    // The wrapper (or a test relay) must pass the SHA-256 hex; without it any later claim would win.
    if (typeof tokenHash !== 'string' || !TOKEN_HASH_RE.test(tokenHash)) return invalid(id);
    if (state.closed || (isReclaim && !state.tokenHash)) return [{ type: 'send', to: id, msg: { t: 'error', code: 'room-gone' } }, closeFx(id, CLOSE.ENDED, 'room-gone')];
    if (state.tokenHash && state.tokenHash !== tokenHash) return [{ type: 'send', to: id, msg: { t: 'error', code: 'room-taken' } }, closeFx(id, CLOSE.TAKEN, 'room-taken')];
    const fx = [];
    const previous = hostId();
    if (previous && previous !== id) { socks.get(previous).claimed = false; fx.push({ type: 'attach', to: previous, attachment: attachment(previous) }, closeFx(previous, CLOSE.REPLACED, 'replaced')); }
    state.tokenHash = tokenHash;
    state.hostGoneAt = null;
    state.lastHostTurn = now(); // the host's hello mints TURN, so a reclaim cannot dodge the refresh limit
    const drops = state.awayDrops;
    state.awayDrops = [];
    socks.get(id).claimed = true;
    fx.push({ type: 'attach', to: id, attachment: attachment(id) }, persist(), { type: 'deleteAlarm' }, { type: 'hello', to: id, role: 'host' });
    for (const guestId of drops) fx.push({ type: 'send', to: id, msg: { t: 'left', guestId } });
    return fx;
  }

  function hostMessage(id, msg, extra) {
    if (msg.t === 'claim' || msg.t === 'reclaim') return claim(id, extra.tokenHash, msg.t === 'reclaim');
    if (!socks.get(id).claimed) return invalid(id);
    const g = msg.guestId ? guestSocket(msg.guestId) : null;
    switch (msg.t) {
      case 'to': return g ? [{ type: 'send', to: g, msg: { t: 'from-host', payload: msg.payload } }] : [];
      case 'admit': {
        if (!g) return [];
        const s = socks.get(g); s.admitted = true;
        return [{ type: 'attach', to: g, attachment: attachment(g) }, { type: 'send', to: g, msg: { t: 'admitted' } }];
      }
      case 'reject': {
        if (!g) return [];
        socks.get(g).dropped = true;
        return [{ type: 'attach', to: g, attachment: attachment(g) }, { type: 'send', to: g, msg: { t: 'rejected', reason: msg.reason, ...(msg.retryAfter !== undefined ? { retryAfter: msg.retryAfter } : {}) } }, closeFx(g, CLOSE.REJECTED, msg.reason)];
      }
      case 'turn-refresh': {
        const t = now();
        if (state.lastHostTurn !== null && t - state.lastHostTurn < HOST_TURN_REFRESH_INTERVAL_MS) return [{ type: 'send', to: id, msg: { t: 'error', code: 'turn-limit' } }];
        state.lastHostTurn = t;
        return [persist(), { type: 'turn', to: id, role: 'host' }];
      }
      case 'close': return endAll([closeFx(id, CLOSE.NORMAL, 'stopped')]);
      default: return invalid(id);
    }
  }

  function guestMessage(id, msg) {
    const s = socks.get(id);
    const t = now();
    if (msg.t === 'join') {
      if (s.guestId) return invalid(id);
      if (state.closed || !state.tokenHash) return [{ type: 'send', to: id, msg: { t: 'ended' } }, closeFx(id, CLOSE.ENDED, 'ended')];
      const host = hostId();
      if (!host) return [{ type: 'send', to: id, msg: { t: 'host-offline' } }, closeFx(id, CLOSE.HOST_OFFLINE, 'host-offline')];
      const fx = dropStale(t);
      joins = joins.filter(at => t - at < 60_000);
      const reject = (reason, retryAfter) => [...fx, { type: 'send', to: id, msg: { t: 'rejected', reason, retryAfter } }, closeFx(id, CLOSE.REJECTED, reason)];
      if (joins.length >= JOINS_PER_MINUTE) return reject('rate', Math.max(1, Math.ceil((joins[0] + 60_000 - t) / 1000)));
      joins.push(t);
      if (pendingGuest()) return reject('busy', 2);
      const waiting = [...socks.values()].filter(live).length;
      if (waiting >= MAX_GUESTS) return reject('full', 30);
      s.guestId = randomId();
      s.joinedAt = t;
      return [...fx, { type: 'attach', to: id, attachment: attachment(id) }, { type: 'hello', to: id, role: 'guest', guestId: s.guestId },
        { type: 'send', to: host, msg: { t: 'join', guestId: s.guestId, protocol: msg.protocol } }];
    }
    if (!s.guestId) return invalid(id);
    if (s.dropped) return [];
    if (msg.t === 'to-host') {
      const host = hostId();
      if (!host) return [{ type: 'send', to: id, msg: { t: 'host-offline' } }, closeFx(id, CLOSE.HOST_OFFLINE, 'host-offline')];
      return [{ type: 'send', to: host, msg: { t: 'from', guestId: s.guestId, payload: msg.payload } }];
    }
    if (msg.t === 'turn') {
      if (!s.admitted) return invalid(id);
      if (s.turns >= TURN_REQUESTS_PER_GUEST) return [{ type: 'send', to: id, msg: { t: 'error', code: 'turn-limit' } }];
      s.turns += 1;
      return [{ type: 'attach', to: id, attachment: attachment(id) }, { type: 'turn', to: id, role: 'guest' }];
    }
    return invalid(id);
  }

  function invalid(id) {
    const s = socks.get(id);
    s.invalid += 1;
    return s.invalid >= MAX_INVALID_MESSAGES ? [closeFx(id, CLOSE.INVALID, 'invalid')] : [];
  }

  const withHeal = fx => [...fx, ...heal()];

  return {
    open(id, role) {
      closedIds.delete(id);
      socks.set(id, entry({ role }));
      return withHeal([{ type: 'attach', to: id, attachment: attachment(id) }]);
    },
    /** raw: the frame's text; extra.tokenHash: SHA-256 hex of a claim's hostToken, computed by the wrapper. */
    message(id, raw, extra = {}) {
      const s = socks.get(id);
      if (!s) return [];
      if (!s.bucket.take(now())) return [closeFx(id, CLOSE.BUDGET, 'budget')];
      const v = validateSignal(s.role, raw);
      if (!v.ok) return withHeal(invalid(id));
      // Frames still in flight on the sockets Stop is closing (a host turn-refresh,
      // a guest turn) would mint TURN credentials nobody revokes and persist a state
      // without endedAt over the tombstone. An ended room does nothing for them.
      if (state.closed && !ENDED_ROOM_FRAMES.has(v.msg.t)) return [];
      return withHeal(s.role === 'host' ? hostMessage(id, v.msg, extra) : guestMessage(id, v.msg));
    },
    /** attachment: the closing socket's deserialized attachment; restores it when an eviction lost the entry. */
    closed(id, attach) {
      if (closedIds.has(id)) return [];
      if (!socks.has(id) && attach && attach.role) socks.set(id, entry({ ...attach, id }));
      const s = socks.get(id);
      if (!s) return withHeal([]);
      socks.delete(id);
      closedIds.add(id);
      const fx = [];
      // hostGoneAt must be null: a claimed host closing while a grace runs is a duplicate close across a hibernation.
      if (s.role === 'host' && s.claimed && state.tokenHash && !state.closed && state.hostGoneAt === null && !hostId()) {
        state.hostGoneAt = now();
        const p = pendingGuest();
        if (p) {
          p.s.dropped = true;
          state.awayDrops.push(p.s.guestId);
          fx.push({ type: 'attach', to: p.id, attachment: attachment(p.id) }, { type: 'send', to: p.id, msg: { t: 'host-offline' } }, closeFx(p.id, CLOSE.HOST_OFFLINE, 'host-offline'));
        }
        fx.unshift(persist(), { type: 'setAlarm', at: state.hostGoneAt + HOST_GRACE_MS });
      }
      if (live(s)) {
        const host = hostId();
        if (host) fx.push({ type: 'send', to: host, msg: { t: 'left', guestId: s.guestId } });
      }
      return withHeal(fx);
    },
    alarm() {
      const fx = dropStale(now());
      if (state.closed) {
        if (endedAt === null) return fx;
        const due = endedAt + ROOM_TOMBSTONE_MS;
        if (now() < due) return [...fx, { type: 'setAlarm', at: due }];
        // No new alarm. endedAt stays, so a retried alarm (a failed deleteAll) wipes again; this core keeps refusing until evicted.
        return [...fx, { type: 'wipe' }];
      }
      if (hostId()) return fx;
      const healed = heal();
      if (healed.length) return [...fx, ...healed];
      if (!state.hostGoneAt) return fx;
      if (now() < state.hostGoneAt + HOST_GRACE_MS) return [...fx, { type: 'setAlarm', at: state.hostGoneAt + HOST_GRACE_MS }];
      return [...fx, ...endAll()];
    },
    get state() { return { ...state }; },
  };
}
