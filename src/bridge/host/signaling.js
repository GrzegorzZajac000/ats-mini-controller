// The host's WebSocket to its BridgeRoom Durable Object.
// It claims the room once, reclaims it after every drop, and reconnects with
// exponential backoff and jitter (1 s → 30 s) for as long as the room's
// 2-minute grace period can still be running. A `hello` after a drop with a
// different `version` means a deploy closed the socket: the caller shows its
// notice then, and only then (a deploy that finds the room hibernating keeps
// the socket, sends nothing, and must show nothing).
//
// Time is measured on the monotonic clock (performance.now()).
//
// Statuses: connecting → online ⇄ reconnecting → expired | failed | closed.
import { HOST_GRACE_MS, MAX_SIGNAL_BYTES } from '../protocol.js';

export const BACKOFF_FIRST_MS = 1000;
export const BACKOFF_MAX_MS = 30_000;
export const HELLO_TIMEOUT_MS = 15_000;
/** A socket must stay online this long before a drop starts a fresh backoff and grace window (each reclaim mints host TURN credentials). */
export const STABLE_ONLINE_MS = 30_000;
/** The room relays a guest's frame (≤ MAX_SIGNAL_BYTES) as `from {guestId, payload}`, a few characters longer. */
export const MAX_INBOUND_CHARS = MAX_SIGNAL_BYTES + 64;
/** The third close for refused frames (4003, 4007) ends the session. */
export const MAX_REFUSED_CLOSES = 3;
const OPEN = 1;
// Close codes from roomCore's CLOSE table (src/bridge/server/roomCore.js):
// - fatal: 4000 replaced (another socket reclaimed with this token), 4001
//   taken, 4002 ended (the room is gone);
// - refused: 4003 invalid (20 frames the room could not accept) and 4007
//   budget (the socket's frame bucket ran dry). A new socket starts with fresh
//   counters, so a page whose frames the room keeps refusing would reclaim,
//   and mint host TURN credentials, forever: these wait the longest backoff,
//   and the third one ends the session (`failed`);
// - anything else is a drop (1006 from a deploy or the network; the
//   guest-only 4004, 4005 and 4006 never reach a host): reconnect with
//   backoff for as long as the grace period can still be running.
const FATAL = new Map([[4000, 'failed'], [4001, 'failed'], [4002, 'expired']]);
const REFUSED = new Set([4003, 4007]);

/** Backoff for the `attempt`-th reconnect (0-based), with 50–100 % jitter. */
export const backoffDelay = (attempt, random = Math.random) => Math.round(Math.min(BACKOFF_MAX_MS, BACKOFF_FIRST_MS * 2 ** attempt) * (0.5 + random() / 2));

/** wss://<host>/api/bridge/room/<roomId>?role=host (ws:// on http). */
export function signalingUrl(origin, roomId) {
  const url = new URL(`/api/bridge/room/${roomId}`, origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.searchParams.set('role', 'host');
  return url.href;
}

export function createHostSignaling({
  url, hostToken, WebSocketImpl = globalThis.WebSocket, now = () => performance.now(),
  setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random,
  onHello, onMessage, onStatus,
}) {
  let ws = null;
  let status = 'idle';
  let version = null;
  let claimed = false;
  let attempt = 0;
  let droppedAt = null;
  let retryTimer = null;
  let helloTimer = null;
  let sockHelloTimer = null;
  let onlineAt = null;
  let claimSent = false;
  let ended = false;
  let settleStart = null;
  let refusedCloses = 0; // for the whole session: a reclaim does not reset it

  const setStatus = (next, extra = {}) => {
    status = next;
    onStatus?.({ status: next, ...extra });
  };
  const clearTimers = () => {
    if (retryTimer !== null) clearTimer(retryTimer);
    if (helloTimer !== null) clearTimer(helloTimer);
    if (sockHelloTimer !== null) clearTimer(sockHelloTimer);
    sockHelloTimer = null;
    retryTimer = null;
    helloTimer = null;
  };
  const end = (next, extra) => {
    if (ended) return;
    ended = true;
    clearTimers();
    const sock = ws;
    ws = null;
    try { sock?.close(1000); } catch { /* already closed */ }
    // Settle start() first: a throwing onStatus must not leave it pending.
    settleStart?.({ ok: false, reason: next });
    settleStart = null;
    setStatus(next, extra);
  };

  function open() {
    let sock;
    try {
      sock = new WebSocketImpl(url);
    } catch {
      // A constructor that throws (a blocked or malformed URL, a browser
      // refusing more sockets) is a drop like any other: backoff, grace, and
      // start()'s own hello deadline, never a rejected start().
      ws = null;
      dropped(undefined);
      return;
    }
    ws = sock;
    claimSent = false;
    // Every socket gets its own hello deadline; on expiry it is dropped like any other drop.
    if (sockHelloTimer !== null) clearTimer(sockHelloTimer);
    sockHelloTimer = setTimer(() => {
      sockHelloTimer = null;
      if (sock !== ws || ended) return;
      ws = null;
      try { sock.close(); } catch { /* already closed */ }
      dropped(undefined);
    }, HELLO_TIMEOUT_MS);
    sock.onopen = () => {
      if (sock !== ws) return;
      sock.send(JSON.stringify({ t: claimed ? 'reclaim' : 'claim', hostToken }));
      claimSent = true;
    };
    sock.onmessage = event => {
      if (sock !== ws) return;
      // JSON text no longer than the room can relay; anything else is junk.
      if (typeof event.data !== 'string' || event.data.length > MAX_INBOUND_CHARS) return;
      let msg;
      try { msg = JSON.parse(event.data); } catch { return; }
      if (msg === null || typeof msg !== 'object') return;
      handle(msg);
    };
    sock.onerror = () => {};
    sock.onclose = event => {
      if (sock !== ws) return;
      ws = null;
      if (sockHelloTimer !== null) { clearTimer(sockHelloTimer); sockHelloTimer = null; }
      dropped(event?.code);
    };
  }

  function handle(msg) {
    if (msg.t === 'hello') {
      const first = !claimed;
      const versionChanged = !first && version !== null && msg.version !== version;
      claimed = true;
      version = msg.version ?? null;
      onlineAt = now();
      if (helloTimer !== null) { clearTimer(helloTimer); helloTimer = null; }
      if (sockHelloTimer !== null) { clearTimer(sockHelloTimer); sockHelloTimer = null; }
      // Settle start() before any callback: a throwing callback must not leave it pending.
      settleStart?.({ ok: true });
      settleStart = null;
      setStatus('online');
      onHello?.({ version: msg.version ?? null, iceServers: Array.isArray(msg.iceServers) ? msg.iceServers : [], turnError: msg.turnError ?? null, first, versionChanged });
      return;
    }
    // Only these two end the session; any other error (e.g. 'turn-limit')
    // is the session's business.
    if (msg.t === 'error' && (msg.code === 'room-gone' || msg.code === 'room-taken')) {
      end(msg.code === 'room-gone' ? 'expired' : 'failed', { code: msg.code });
      return;
    }
    onMessage?.(msg);
  }

  function dropped(code) {
    if (ended) return;
    // Backoff and grace restart only after a socket proved stable; one that dies
    // soon after each hello keeps the same backoff and the same grace window.
    if (onlineAt !== null && now() - onlineAt >= STABLE_ONLINE_MS) { attempt = 0; droppedAt = null; }
    onlineAt = null;
    if (FATAL.has(code)) { end(FATAL.get(code), { code }); return; }
    const refused = REFUSED.has(code);
    if (refused) {
      refusedCloses += 1;
      if (refusedCloses >= MAX_REFUSED_CLOSES) { end('failed', { code }); return; }
    }
    droppedAt ??= now();
    if (claimed && now() - droppedAt >= HOST_GRACE_MS) { end('expired'); return; }
    setStatus(claimed ? 'reconnecting' : 'connecting');
    const delay = refused ? Math.round(BACKOFF_MAX_MS * (0.5 + random() / 2)) : backoffDelay(attempt, random);
    retryTimer = setTimer(() => { retryTimer = null; open(); }, delay);
    attempt += 1;
  }

  return {
    /** Opens the socket and claims the room; resolves { ok } at the first hello (or failure). */
    start() {
      ended = false;
      setStatus('connecting');
      const result = new Promise(resolve => { settleStart = resolve; });
      helloTimer = setTimer(() => { helloTimer = null; if (!claimed) end('failed', { code: 'timeout' }); }, HELLO_TIMEOUT_MS);
      open();
      return result;
    },
    /** Sends one signaling message; false when the socket is not online. */
    send(msg) {
      if (!ws || ws.readyState !== OPEN || status !== 'online') return false;
      ws.send(JSON.stringify(msg));
      return true;
    },
    /** "Stop": tells the room to end (when it can), then closes for good. */
    close() {
      if (ws && ws.readyState === OPEN && claimSent) {
        try { ws.send(JSON.stringify({ t: 'close' })); } catch { /* closing anyway */ }
      }
      end('closed');
    },
    get status() { return status; },
    get version() { return version; },
  };
}
