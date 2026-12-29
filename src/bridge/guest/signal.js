// The guest's signaling WebSocket for ONE join attempt:
// open, `join`, then wait for frames by type. A terminal frame (rejected,
// ended, host-offline) or a socket that drops mid-handshake rejects every
// waiter with a JoinError the session turns into a screen or a retry. Once
// the attempt has finished (`settle()`), a close is expected and ignored.
import { STUN_ONLY } from '../protocol.js';
import { parseRoomFrame } from './frames.js';

/**
 * kind: 'password' | 'protocol' | 'full' | 'busy' | 'rate' (the host's or
 * the DO's refusal) | 'ended' | 'hostOffline' | 'server' (the socket never
 * opened) | 'dropped' (it closed mid-handshake: a deploy, or the DO
 * dropping an unadmitted handshake older than 20 s when the next guest
 * joins; also a socket the room closed before the own-TURN fallback could
 * use it) | 'timeout' | 'auth' (a host MAC or share did not verify) |
 * 'failed' (no media path even with TURN, the DO's `error`, e.g.
 * turn-limit, a malformed room id, or a restart offer without a fresh ICE
 * ufrag) | 'cancelled'. 'server' also covers a WebSocket constructor or URL
 * error, not only a socket that never opened.
 */
export class JoinError extends Error {
  constructor(kind, { retryAfter, cause } = {}) {
    super(kind, cause ? { cause } : undefined);
    this.name = 'JoinError';
    this.kind = kind;
    this.retryAfter = retryAfter;
  }
}

/** wss://<this host>/api/bridge/room/<roomId>?role=guest (ws: on http, for `next dev`). */
export function bridgeSocketUrl(roomId, loc = globalThis.location) {
  const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${loc.host}/api/bridge/room/${roomId}?role=guest`;
}

/**
 * STUN only (guest TURN is the fallback). The Playwright
 * build sets NEXT_PUBLIC_BRIDGE_LOCAL_ICE=1 for host candidates only, so its
 * strict network fixture never sees a STUN request.
 */
export function guestIceServers(localOnly = process.env.NEXT_PUBLIC_BRIDGE_LOCAL_ICE === '1') {
  return localOnly ? [] : STUN_ONLY.map(server => ({ urls: [...server.urls] }));
}

const keyOf = msg => (msg.t === 'from-host' ? `payload:${msg.payload.t}` : msg.t);

export function openSignal(ws) {
  const queue = [];
  const waiters = new Set();
  let failure = null;
  let opened = false;
  let settled = false;
  let onCandidates = null;
  let terminalFailure = null;
  let rejectTerminal = () => {};
  /** Rejects on a terminal frame (rejected, ended, host-offline, error) or a cancel; a plain close is not one, ICE may still connect without the socket. */
  const terminal = new Promise((_, reject) => { rejectTerminal = reject; });
  terminal.catch(() => {});

  function fail(error, { isTerminal = true } = {}) {
    if (failure || settled) return;
    failure = error;
    if (isTerminal) { terminalFailure = error; rejectTerminal(error); }
    for (const w of waiters) w.reject(error);
    waiters.clear();
  }

  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => { opened = true; resolve(); }, { once: true });
    ws.addEventListener('close', () => {
      if (!opened) reject(new JoinError('server'));
      else fail(new JoinError('dropped'), { isTerminal: false });
    });
  });
  ready.catch(() => {});

  ws.addEventListener('message', event => {
    const parsed = parseRoomFrame(event.data);
    if (!parsed.ok) return;
    const msg = parsed.msg;
    if (msg.t === 'rejected') { fail(new JoinError(msg.reason, { retryAfter: msg.retryAfter })); return; }
    if (msg.t === 'ended') { fail(new JoinError('ended')); return; }
    if (msg.t === 'host-offline') { fail(new JoinError('hostOffline')); return; }
    if (msg.t === 'error') { fail(new JoinError('failed')); return; }
    if (msg.t === 'from-host' && msg.payload.t === 'cand') { onCandidates?.(msg.payload); return; }
    const key = keyOf(msg);
    for (const w of waiters) {
      if (w.key === key) { waiters.delete(w); w.resolve(msg); return; }
    }
    queue.push(msg);
  });

  return {
    ready,
    terminal,
    get terminalFailure() { return terminalFailure; },
    get open() { return ws.readyState === 1; },
    send(msg) {
      if (ws.readyState !== 1) return false;
      ws.send(JSON.stringify(msg));
      return true;
    },
    /** The next frame of `key` ('hello', 'turn', 'admitted', 'payload:cpace1' …). */
    next(key, ms) {
      if (failure) return Promise.reject(failure);
      const i = queue.findIndex(m => keyOf(m) === key);
      if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = {
          key,
          resolve: v => { clearTimeout(w.timer); resolve(v); },
          reject: e => { clearTimeout(w.timer); reject(e); },
        };
        w.timer = setTimeout(() => { waiters.delete(w); reject(new JoinError('timeout')); }, ms);
        waiters.add(w);
      });
    },
    onCandidates(fn) { onCandidates = fn; },
    fail,
    /** The handshake is over: a close from now on is expected. */
    settle() { settled = true; },
    close(code = 1000, reason = 'done') {
      settled = true;
      for (const w of waiters) clearTimeout(w.timer);
      waiters.clear();
      try { ws.close(code, reason); } catch { /* already closing */ }
    },
  };
}
