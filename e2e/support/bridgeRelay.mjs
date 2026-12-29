// The remote bridge's signaling server for Playwright: the REAL RoomCore
// (src/bridge/server/roomCore.js), driven the way the BridgeRoom Durable
// Object drives it (src/bridge/server/BridgeRoom.js), behind
// browserContext.routeWebSocket. Nothing leaves the test runner, so the strict
// network fixture stays strict and no Worker is needed (`next start` has no
// WebSocket endpoint at all).
//
// Differences from BridgeRoom, each on purpose:
// - TURN is never minted. The host's hello and every `turn` answer carry the
//   relay's `iceServers` (default [], so the browsers use host candidates only)
//   and its `turnError` (default none).
// - No hibernation: socket attachments live in memory.
// - Alarms are Node timers on a relay clock that `advance(ms)` moves forward,
//   so a 2-minute grace period ends in a test without waiting.
// - The 4xx answers of src/bridge/server/route.js (bad room id, unknown role)
//   become an immediate close with 1006: what a browser reports for a refused
//   upgrade. Origin checks are Plan A's unit tests, not this relay's job.
// - `redeploy()` stands in for a Cloudflare deploy (spec section 2, step 7).
//
// - Effects are serialized like BridgeRoom.enqueue: a FIFO, so a virtual peer
//   that answers from inside onFrame/onJoin runs after the current batch.
// - A `hold` parks single inbound frames; it never stalls the whole socket.
//
// Close semantics: Playwright's WebSocketRoute.close() reaches the page as a
// clean close (wasClean: true) with no `error` event, while a real failed
// upgrade fires `error` and then close 1006 with wasClean: false. The bridge
// clients ignore both (they act on the code alone), so the stand-in is safe.
//
// Every frame in either direction is kept in `log`, for assertions.
import { createHash, randomBytes } from 'node:crypto';
import { createRoomCore } from '../../src/bridge/server/roomCore.js';
import { MAX_SMALL_SIGNAL_BYTES, PROTOCOL_VERSION, ROOM_ID_RE } from '../../src/bridge/protocol.js';
import { BRIDGE_PREFIX } from '../../src/bridge/server/route.js';

const ROOM_PATH = new RegExp(`^${BRIDGE_PREFIX}room/(${ROOM_ID_RE.source.slice(1, -1)})$`);
// Node runs a longer setTimeout after 1 ms (TimeoutOverflowWarning). The
// 30-day tombstone alarm of an ended room is longer: it fires only through
// advance().
const MAX_TIMER_MS = 2 ** 31 - 1;
/** The URL predicate for routeWebSocket: every bridge socket, valid or not. */
export const isBridgeSocket = url => url.pathname.startsWith(BRIDGE_PREFIX);
const newId = () => randomBytes(9).toString('base64url');
const sha256Hex = text => createHash('sha256').update(text, 'utf8').digest('hex');
const parse = raw => { try { return JSON.parse(raw); } catch { return raw; } };

export function createBridgeRelay({ version = 'e2e-1', iceServers = [], turnError = null } = {}) {
  let currentVersion = version;
  let offset = 0;
  const now = () => Date.now() + offset;
  const rooms = new Map();
  const refused = new Set(); // roles whose new sockets are refused, as if the Worker were unreachable
  const holds = []; // { match, queue } — inbound frames parked until release()
  const log = [];
  let disposed = false;
  const queue = [];
  let draining = false;
  // BridgeRoom.enqueue: events and their effects run strictly in arrival order.
  function enqueue(fn) {
    if (disposed) return;
    queue.push(fn);
    if (draining) return;
    draining = true;
    let failure;
    try {
      while (queue.length) {
        try { queue.shift()(); } catch (error) { failure ??= { error }; } // one throwing effect must not strand the rest, as in BridgeRoom's chain
      }
    } finally { draining = false; }
    if (failure) throw failure.error;
  }

  function roomFor(roomId) {
    if (!rooms.has(roomId)) {
      rooms.set(roomId, { roomId, stored: undefined, sockets: new Map(), alarm: null, alarmAt: null, revoked: 0, core: createRoomCore({ stored: undefined, sockets: [], now, randomId: newId }) });
    }
    return rooms.get(roomId);
  }

  function out(room, sock, msg) {
    if (!sock?.open) return;
    log.push({ roomId: room.roomId, socket: sock.id, role: sock.role, dir: 'out', msg });
    try { sock.route.send(JSON.stringify(msg)); } catch { /* gone; its close follows */ }
  }

  function close(room, sock, code, reason) {
    if (!sock?.open) return;
    sock.open = false;
    log.push({ roomId: room.roomId, socket: sock.id, role: sock.role, dir: 'close', by: 'relay', code, reason });
    sock.route.close({ code, reason }).catch(() => {});
    // workerd reports a server-side close back to the object as its own event.
    setImmediate(() => closed(room, sock));
  }

  function closed(room, sock) {
    if (disposed || sock.handled || sock.evicted) return;
    sock.handled = true;
    room.sockets.delete(sock.id);
    enqueue(() => apply(room, room.core.closed(sock.id, sock.attachment)));
  }

  function clearAlarm(room) {
    clearTimeout(room.alarm);
    room.alarm = null;
    room.alarmAt = null;
  }

  function setAlarm(room, at) {
    if (disposed) return;
    clearAlarm(room);
    room.alarmAt = at;
    const delay = Math.max(0, at - now());
    if (delay <= MAX_TIMER_MS) room.alarm = setTimeout(() => fireAlarm(room), delay);
  }

  function fireAlarm(room) {
    clearAlarm(room);
    enqueue(() => apply(room, room.core.alarm()));
  }

  function apply(room, effects) {
    if (disposed) return;
    for (const fx of effects) {
      const sock = fx.to ? room.sockets.get(fx.to) : null;
      switch (fx.type) {
        case 'send': out(room, sock, fx.msg); break;
        case 'hello':
          out(room, sock, fx.role === 'host'
            ? { t: 'hello', version: currentVersion, protocol: PROTOCOL_VERSION, iceServers, ...(turnError ? { turnError } : {}) }
            : { t: 'hello', version: currentVersion, protocol: PROTOCOL_VERSION, guestId: fx.guestId });
          break;
        case 'turn': out(room, sock, { t: 'turn', iceServers, ...(turnError ? { turnError } : {}) }); break;
        case 'close': close(room, sock, fx.code, fx.reason); break;
        case 'attach': if (sock) sock.attachment = fx.attachment; break;
        case 'persist': room.stored = structuredClone(fx.state); break;
        case 'wipe': room.stored = undefined; clearAlarm(room); break; // deleteAll() drops the alarm too; a tombstone's setAlarm follows
        case 'setAlarm': setAlarm(room, fx.at); break;
        case 'deleteAlarm': clearAlarm(room); break;
        case 'revokeTurn': room.revoked += 1; break;
        default: throw new Error(`unknown effect ${fx.type}`);
      }
    }
  }

  function connect(route) {
    if (disposed) return;
    const url = new URL(route.url());
    const roomId = url.pathname.match(ROOM_PATH)?.[1];
    const role = url.searchParams.get('role');
    if (!roomId || (role !== 'host' && role !== 'guest') || refused.has(role)) {
      log.push({ roomId: roomId ?? null, socket: null, role, dir: 'refused', url: url.pathname + url.search });
      route.close({ code: 1006, reason: '' }).catch(() => {});
      return;
    }
    const room = roomFor(roomId);
    const sock = { id: newId(), role, route, open: true, handled: false, evicted: false, attachment: null };
    room.sockets.set(sock.id, sock);
    route.onMessage(data => {
      if (!sock.open) return;
      const raw = typeof data === 'string' ? data : null;
      const msg = raw === null ? data : parse(raw);
      log.push({ roomId, socket: sock.id, role, dir: 'in', msg });
      const deliver = () => {
        if (!sock.open) return;
        const extra = {};
        if (raw && raw.length <= MAX_SMALL_SIGNAL_BYTES && (msg?.t === 'claim' || msg?.t === 'reclaim') && typeof msg.hostToken === 'string') {
          extra.tokenHash = sha256Hex(msg.hostToken);
        }
        enqueue(() => apply(room, room.core.message(sock.id, raw, extra)));
      };
      const hold = holds.find(h => h.match({ role, msg }));
      if (hold) hold.queue.push(deliver);
      else deliver();
    });
    route.onClose((code, reason) => {
      if (!sock.open) return;
      sock.open = false;
      log.push({ roomId, socket: sock.id, role, dir: 'close', by: 'page', code, reason });
      closed(room, sock);
    });
    enqueue(() => apply(room, room.core.open(sock.id, role)));
  }

  /**
   * A socket driven from Node instead of a page: the same RoomCore path, no
   * browser. onFrame(msg, socket) runs for every frame the relay sends it.
   */
  function virtualSocket(roomId, role, onFrame = () => {}) {
    const sent = [];
    const handlers = { message: () => {}, close: () => {} };
    let closedWith = null;
    const socket = {
      sent,
      get closedWith() { return closedWith; },
      say: msg => handlers.message(JSON.stringify(msg)),
      hangUp: (code = 1006) => handlers.close(code, ''),
    };
    connect({
      url: () => `ws://relay.invalid/api/bridge/room/${roomId}?role=${role}`,
      send: text => { const msg = JSON.parse(text); sent.push(msg); onFrame(msg, socket); },
      close: async options => { closedWith = options; },
      onMessage: handler => { handlers.message = handler; },
      onClose: handler => { handlers.close = handler; },
    });
    return socket;
  }

  return {
    log,
    /** Routes every /api/bridge/* WebSocket of a browser context to this relay. */
    async attach(context) { await context.routeWebSocket(isBridgeSocket, route => connect(route)); },
    /** For unit tests: hand the relay a WebSocketRoute-shaped object directly. */
    connect,
    get version() { return currentVersion; },
    /** The relay clock (RoomCore's `now`), ms. */
    now,
    /** Moves the relay clock forward and fires every alarm that falls due. */
    advance(ms) {
      offset += ms;
      for (const room of rooms.values()) {
        // The real timer was armed for the old clock: re-arm it for what is left.
        if (room.alarmAt !== null && room.alarmAt > now()) setAlarm(room, room.alarmAt);
        // An alarm can set the next one (grace → tombstone): fire until none is due.
        for (let guard = 0; room.alarmAt !== null && room.alarmAt <= now() && guard < 10; guard += 1) fireAlarm(room);
      }
    },
    /** New sockets of `role` close at once with 1006 until accept(role): the Worker is unreachable. */
    refuse(role) { refused.add(role); },
    accept(role) { refused.delete(role); },
    /**
     * A deploy (spec section 2, step 7). drop: true is the "Durable Object was
     * active" case: every socket closes with 1006 and a fresh RoomCore starts
     * from the persisted state, as a new isolate would. drop: false is the
     * "hibernated" case: the sockets stay, the core is rebuilt from their
     * attachments as on wake, and the version changes. The alarm is durable
     * storage and survives both.
     */
    redeploy({ version: next, drop }) {
      currentVersion = next;
      if (!drop) {
        for (const room of rooms.values()) {
          const sockets = [...room.sockets.values()].filter(s => s.open).map(s => s.attachment).filter(a => a?.id);
          room.core = createRoomCore({ stored: room.stored, sockets, now, randomId: newId });
        }
        return;
      }
      for (const room of rooms.values()) {
        for (const sock of room.sockets.values()) {
          sock.evicted = true;
          if (!sock.open) continue;
          sock.open = false;
          log.push({ roomId: room.roomId, socket: sock.id, role: sock.role, dir: 'close', by: 'relay', code: 1006, reason: 'deploy' });
          sock.route.close({ code: 1006, reason: '' }).catch(() => {});
        }
        room.sockets.clear();
        room.core = createRoomCore({ stored: room.stored, sockets: [], now, randomId: newId });
      }
    },
    /** Closes the claimed host socket with `code` (default 1006), nothing else: a dropped connection. */
    dropHost(roomId, code = 1006) {
      const room = rooms.get(roomId);
      const host = [...(room?.sockets.values() ?? [])].find(s => s.role === 'host' && s.attachment?.claimed && s.open);
      if (!host) throw new Error(`no claimed host socket in room ${roomId}`);
      close(room, host, code, '');
    },
    /**
     * A host without a browser: claims `roomId` and answers each join with
     * `onJoin(guestId, host)` (default: nothing, so the guest waits for cpace1).
     * For guest screens that need a room in a given state (busy, full,
     * protocol refusal, host away) without a radio or WebRTC.
     */
    virtualHost(roomId, { onJoin = () => {} } = {}) {
      const host = virtualSocket(roomId, 'host', (msg, socket) => { if (msg.t === 'join') onJoin(msg.guestId, socket); });
      host.say({ t: 'claim', hostToken: randomBytes(32).toString('base64url') });
      return host;
    },
    /** A guest without a browser, joined (not admitted) to `roomId`. */
    virtualGuest(roomId) {
      const guest = virtualSocket(roomId, 'guest');
      guest.say({ t: 'join', protocol: PROTOCOL_VERSION });
      return guest;
    },
    /**
     * Parks every inbound frame matching match({ role, msg }) until release().
     * A hold never released drops them (dispose() clears it).
     */
    hold(match) {
      const hold = { match, queue: [] };
      holds.push(hold);
      return {
        get count() { return hold.queue.length; },
        release() {
          const at = holds.indexOf(hold);
          if (at !== -1) holds.splice(at, 1);
          for (const deliver of hold.queue.splice(0)) deliver();
        },
      };
    },
    /** A snapshot of one room for assertions. */
    room(roomId) {
      const room = rooms.get(roomId);
      if (!room) return null;
      return {
        state: room.core.state,
        stored: room.stored ?? null,
        alarmAt: room.alarmAt,
        revoked: room.revoked,
        sockets: [...room.sockets.values()].filter(s => s.open).map(s => ({ id: s.id, role: s.role, ...(s.attachment ?? {}) })),
      };
    },
    /** The only room's id (bridge specs share one radio, so one room at a time). */
    roomId() {
      const ids = [...rooms.keys()];
      if (ids.length !== 1) throw new Error(`expected exactly one room, found ${ids.length}`);
      return ids[0];
    },
    /** Frames of one type, oldest first: relay.frames('in', 'join'). */
    frames(dir, t) { return log.filter(e => e.dir === dir && (t === undefined || e.msg?.t === t)); },
    dispose() {
      disposed = true;
      queue.length = 0;
      for (const room of rooms.values()) clearAlarm(room);
      rooms.clear();
      holds.length = 0;
    },
  };
}
