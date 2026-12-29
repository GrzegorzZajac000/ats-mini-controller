// The BridgeRoom Durable Object: one per room id, WebSocket Hibernation API,
// SQLite-backed (the only kind the Free plan allows). A thin wrapper that
// turns RoomCore's effects into socket, storage, alarm and TURN calls.
// A plain class on purpose: no `cloudflare:workers` import, so the
// unit tests can construct it with fakes. Relative imports only.
/* global WebSocketPair -- a workerd global; the unit tests stub it */
import { createRoomCore } from './roomCore.js';
import { mintIceServers, revokeTurn } from './turn.js';
import { MAX_SMALL_SIGNAL_BYTES, PROTOCOL_VERSION, TURN_TTL_GUEST, TURN_TTL_HOST } from '../protocol.js';
import { randomBytes, toBase64url, toHex } from '../bytes.js';

const ROOM_KEY = 'room';
const TURN_USERS_KEY = 'turnUsers';
// Revocation fans out one subrequest per username; the Free plan caps a request at 50. Older credentials just expire with their TTL.
const MAX_REVOCABLE_TURN_USERS = 8; // plus the newest host credential, so a revocation is at most 9 fetches
const newId = () => toBase64url(randomBytes(9));

async function sha256Hex(text) {
  return toHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

export class BridgeRoom {
  constructor(ctx, env, { fetchImpl } = {}) {
    this.ctx = ctx;
    this.env = env;
    this.fetchImpl = fetchImpl;
    this.core = null;
    this.chain = Promise.resolve(); // events and their effects run strictly in arrival order (the TURN fetches are network awaits that input gates do not cover)
    ctx.blockConcurrencyWhile(async () => {
      const stored = await ctx.storage.get(ROOM_KEY);
      const sockets = ctx.getWebSockets().map(ws => ws.deserializeAttachment()).filter(a => a?.id);
      this.core = createRoomCore({ stored, sockets, randomId: newId });
    });
  }

  /** Runs fn after every earlier event has finished; a failure does not poison the chain. */
  enqueue(fn) {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => {});
    return run;
  }

  async fetch(request) {
    const role = new URL(request.url).searchParams.get('role');
    const [client, server] = Object.values(new WebSocketPair());
    const id = newId();
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id, role });
    await this.enqueue(() => this.applyNow(this.core.open(id, role)));
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws, data) {
    const id = ws.deserializeAttachment()?.id;
    const raw = typeof data === 'string' ? data : null;
    return this.enqueue(async () => {
      const extra = {};
      if (raw && raw.length <= MAX_SMALL_SIGNAL_BYTES) {
        try {
          const msg = JSON.parse(raw);
          if ((msg?.t === 'claim' || msg?.t === 'reclaim') && typeof msg.hostToken === 'string') extra.tokenHash = await sha256Hex(msg.hostToken);
        } catch { /* the core refuses it as invalid */ }
      }
      await this.applyNow(this.core.message(id, raw, extra));
    });
  }

  // closed() gets the attachment too: workerd's getWebSockets() omits a disconnecting socket, so after an eviction this is all the core knows. It is idempotent.
  webSocketClose(ws) { const a = ws.deserializeAttachment(); return this.enqueue(() => this.applyNow(this.core.closed(a?.id, a))); }
  webSocketError(ws) { const a = ws.deserializeAttachment(); return this.enqueue(() => this.applyNow(this.core.closed(a?.id, a))); }
  alarm() { return this.enqueue(() => this.applyNow(this.core.alarm())); }

  /** Test seam and public entry for a list of effects: queued behind everything already running. */
  apply(effects) { return this.enqueue(() => this.applyNow(effects)); }

  socket(id) { return this.ctx.getWebSockets(id)[0] ?? null; }

  send(id, msg) {
    try { this.socket(id)?.send(JSON.stringify(msg)); } catch { /* gone; its close event follows */ }
  }

  async mint(role) {
    const minted = await mintIceServers({ keyId: this.env.REALTIME_TURN_KEY_ID, token: this.env.REALTIME_TURN_KEY_API_TOKEN, ttl: role === 'host' ? TURN_TTL_HOST : TURN_TTL_GUEST, fetchImpl: this.fetchImpl });
    if (minted.username) {
      const all = [...((await this.ctx.storage.get(TURN_USERS_KEY)) ?? []), { username: minted.username, role }];
      const keep = all.slice(-MAX_REVOCABLE_TURN_USERS);
      const lastHost = all.findLast(u => u.role === 'host');
      if (lastHost && !keep.includes(lastHost)) keep.unshift(lastHost); // Stop must always be able to revoke the host's credential
      await this.ctx.storage.put(TURN_USERS_KEY, keep);
    }
    return minted;
  }

  async applyNow(effects) {
    const version = this.env.CF_VERSION_METADATA?.id ?? null;
    for (const fx of effects) {
      switch (fx.type) {
        case 'send': this.send(fx.to, fx.msg); break;
        case 'hello': {
          if (fx.role === 'host') {
            const { iceServers, error } = await this.mint('host');
            this.send(fx.to, { t: 'hello', version, protocol: PROTOCOL_VERSION, iceServers, ...(error ? { turnError: error } : {}) });
          } else {
            this.send(fx.to, { t: 'hello', version, protocol: PROTOCOL_VERSION, guestId: fx.guestId });
          }
          break;
        }
        case 'turn': {
          const { iceServers, error } = await this.mint(fx.role);
          this.send(fx.to, { t: 'turn', iceServers, ...(error ? { turnError: error } : {}) });
          break;
        }
        case 'close': try { this.socket(fx.to)?.close(fx.code, fx.reason); } catch { /* already closing */ } break;
        case 'attach': this.socket(fx.to)?.serializeAttachment(fx.attachment); break;
        case 'persist': await this.ctx.storage.put(ROOM_KEY, fx.state); break;
        case 'wipe': await this.ctx.storage.deleteAll(); break;
        case 'setAlarm': await this.ctx.storage.setAlarm(fx.at); break;
        case 'deleteAlarm': await this.ctx.storage.deleteAlarm(); break;
        case 'revokeTurn': {
          const users = (await this.ctx.storage.get(TURN_USERS_KEY)) ?? [];
          await Promise.all(users.map(({ username }) => revokeTurn({ keyId: this.env.REALTIME_TURN_KEY_ID, token: this.env.REALTIME_TURN_KEY_API_TOKEN, username, fetchImpl: this.fetchImpl })));
          await this.ctx.storage.delete(TURN_USERS_KEY);
          break;
        }
        default: throw new Error(`unknown effect ${fx.type}`);
      }
    }
  }
}
