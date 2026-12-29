// @vitest-environment node
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { BridgeRoom } from '@/bridge/server/BridgeRoom';
import { ROOM_TOMBSTONE_MS } from '@/bridge/server/roomCore';

const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
const ICE = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.cloudflare.com:53'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:53?transport=udp', 'turns:turn.cloudflare.com:443?transport=tcp'], username: 'u1', credential: 'c1' }] };
const okFetch = (body = ICE, status = 201) => vi.fn(async () => ({ ok: status < 300, status, json: async () => body }));
class FakeSocket {
  constructor() { this.sent = []; this.closed = null; this.attachment = null; }
  send(text) { this.sent.push(JSON.parse(text)); }
  close(code, reason) { this.closed = { code, reason }; }
  serializeAttachment(a) { this.attachment = structuredClone(a); }
  deserializeAttachment() { return this.attachment; }
}
function fakeCtx() {
  const sockets = [];
  const store = new Map();
  const ctx = {
    sockets, store, alarm: null, ready: null,
    blockConcurrencyWhile(fn) { ctx.ready = fn(); return ctx.ready; },
    acceptWebSocket(ws, tags) { ws.tags = tags; sockets.push(ws); },
    getWebSockets(tag) { return sockets.filter(ws => !tag || ws.tags.includes(tag)); },
    storage: {
      get: async k => store.get(k), put: async (k, v) => { store.set(k, structuredClone(v)); }, delete: async k => { store.delete(k); },
      // Like workerd from compatibility date 2026-02-24 (wrangler.jsonc is later): deleteAll() also deletes the alarm.
      deleteAll: async () => { store.clear(); ctx.alarm = null; }, setAlarm: async at => { ctx.alarm = at; }, deleteAlarm: async () => { ctx.alarm = null; },
    },
  };
  return ctx;
}

describe('BridgeRoom Durable Object', () => {
  let ctx;
  let room;
  let pairs;
  beforeEach(async () => {
    pairs = [];
    vi.stubGlobal('WebSocketPair', function WebSocketPair() { const client = new FakeSocket(); const server = new FakeSocket(); pairs.push(server); return { 0: client, 1: server }; });
    const OrigResponse = globalThis.Response;
    vi.stubGlobal('Response', class extends OrigResponse { constructor(body, init = {}) { super(body, { ...init, status: init.status === 101 ? 200 : init.status }); this.webSocket = init.webSocket; } });
    ctx = fakeCtx();
    room = new BridgeRoom(ctx, { REALTIME_TURN_KEY_ID: 'k', REALTIME_TURN_KEY_API_TOKEN: 't', CF_VERSION_METADATA: { id: 'v1' } }, { fetchImpl: okFetch() });
    await ctx.ready;
  });
  afterEach(() => vi.unstubAllGlobals());
  const connect = async role => { await room.fetch(new Request(`https://x/api/bridge/room/${ROOM}?role=${role}`)); return pairs.at(-1); };
  // An ended room keeps only its tombstone, with the alarm that removes it.
  const expectOnlyTombstone = () => {
    expect([...ctx.store.keys()]).toEqual(['room']);
    expect(ctx.store.get('room')).toEqual({ closed: true, endedAt: expect.any(Number) });
    expect(ctx.alarm).toBe(ctx.store.get('room').endedAt + ROOM_TOMBSTONE_MS);
  };

  it('greets a claiming host with the version and TURN servers, storing only the token hash', async () => {
    const host = await connect('host');
    await room.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    expect(host.sent[0]).toMatchObject({ t: 'hello', version: 'v1', protocol: 1 });
    expect(host.sent[0].iceServers.flatMap(s => s.urls)).not.toContain('stun:stun.cloudflare.com:53');
    expect(JSON.stringify([...ctx.store.values()])).not.toContain('B'.repeat(43));
    expect(ctx.store.get('turnUsers')).toEqual([{ username: 'u1', role: 'host' }]);
  });

  it('runs a join, a relay and an admission end to end', async () => {
    const host = await connect('host');
    await room.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    const guest = await connect('guest');
    await room.webSocketMessage(guest, JSON.stringify({ t: 'join', protocol: 1 }));
    const { guestId } = guest.sent[0];
    expect(guest.sent[0]).toMatchObject({ t: 'hello', version: 'v1' });
    expect(host.sent.at(-1)).toEqual({ t: 'join', guestId, protocol: 1 });
    await room.webSocketMessage(host, JSON.stringify({ t: 'admit', guestId }));
    await room.webSocketMessage(guest, JSON.stringify({ t: 'turn' }));
    expect(guest.sent.map(m => m.t)).toEqual(['hello', 'admitted', 'turn']);
    expect(guest.attachment).toMatchObject({ role: 'guest', guestId, admitted: true });
  });

  it('starts the grace alarm when the host drops and ends the room when it fires', async () => {
    const host = await connect('host');
    await room.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    await room.webSocketClose(host);
    expect(ctx.alarm).toBeGreaterThan(Date.now());
    vi.spyOn(Date, 'now').mockReturnValue(ctx.alarm);
    await room.alarm();
    expectOnlyTombstone();
  });

  it('rebuilds its state from storage and attachments after an eviction', async () => {
    const host = await connect('host');
    await room.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    const again = new BridgeRoom(ctx, { CF_VERSION_METADATA: { id: 'v2' } }, { fetchImpl: okFetch() });
    await ctx.ready;
    const guest = await (async () => { await again.fetch(new Request(`https://x/api/bridge/room/${ROOM}?role=guest`)); return pairs.at(-1); })();
    await again.webSocketMessage(guest, JSON.stringify({ t: 'join', protocol: 1 }));
    expect(guest.sent[0]).toMatchObject({ t: 'hello', version: 'v2' });
    expect(host.sent.at(-1)).toMatchObject({ t: 'join' });
  });
  it('survives an eviction in which the dropped host is no longer listed, then revokes TURN and wipes to a tombstone at the alarm', async () => {
    const host = await connect('host');
    await room.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    const claimed = host.deserializeAttachment();
    ctx.sockets.splice(ctx.sockets.indexOf(host), 1); // workerd omits a disconnecting socket
    const fetchImpl = okFetch({}, 200);
    const again = new BridgeRoom(ctx, { REALTIME_TURN_KEY_ID: 'k', REALTIME_TURN_KEY_API_TOKEN: 't', CF_VERSION_METADATA: { id: 'v2' } }, { fetchImpl });
    await ctx.ready;
    await again.webSocketClose(host);
    expect(claimed).toMatchObject({ role: 'host', claimed: true });
    expect(ctx.alarm).toBeGreaterThan(Date.now());
    vi.spyOn(Date, 'now').mockReturnValue(ctx.alarm);
    await again.alarm();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expectOnlyTombstone();
  });

  it('keeps the newest 8 TURN usernames plus the newest host one, and revokes exactly those', async () => {
    let n = 0;
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 201, json: async () => ({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }, { urls: ['turn:turn.cloudflare.com:3478?transport=udp'], username: `u${++n}`, credential: 'c' }] }) }));
    const r = new BridgeRoom(ctx, { REALTIME_TURN_KEY_ID: 'k', REALTIME_TURN_KEY_API_TOKEN: 't', CF_VERSION_METADATA: { id: 'v1' } }, { fetchImpl });
    await ctx.ready;
    await r.mint('host');
    for (let i = 0; i < 9; i += 1) await r.mint('guest');
    expect(ctx.store.get('turnUsers').map(u => u.username)).toEqual(['u1', 'u3', 'u4', 'u5', 'u6', 'u7', 'u8', 'u9', 'u10']);
    fetchImpl.mockClear();
    await r.apply([{ type: 'revokeTurn' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(9);
  });

  it('on Stop revokes the stored credentials before the wipe, driven through the real core', async () => {
    const order = [];
    const fetchImpl = vi.fn(async url => { order.push(String(url).includes('revoke') ? 'revoke' : 'mint'); return { ok: true, status: 201, json: async () => ICE }; });
    const r = new BridgeRoom(ctx, { REALTIME_TURN_KEY_ID: 'k', REALTIME_TURN_KEY_API_TOKEN: 't', CF_VERSION_METADATA: { id: 'v1' } }, { fetchImpl });
    await ctx.ready;
    const realDeleteAll = ctx.storage.deleteAll;
    ctx.storage.deleteAll = async () => { order.push('wipe'); return realDeleteAll(); };
    const host = await (async () => { await r.fetch(new Request(`https://x/api/bridge/room/${ROOM}?role=host`)); return pairs.at(-1); })();
    await r.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    await r.webSocketMessage(host, JSON.stringify({ t: 'close' }));
    expect(order).toEqual(['mint', 'revoke', 'wipe']);
    expectOnlyTombstone();
  });

  const deferredFetch = () => {
    const gate = { release: null };
    const pending = new Promise(res => { gate.release = res; });
    const fetchImpl = vi.fn(async () => { await pending; return { ok: true, status: 201, json: async () => ICE }; });
    return { fetchImpl, release: gate.release };
  };

  it('sends the host its hello first even when a guest joins while the mint is in flight', async () => {
    const { fetchImpl, release } = deferredFetch();
    const r = new BridgeRoom(ctx, { REALTIME_TURN_KEY_ID: 'k', REALTIME_TURN_KEY_API_TOKEN: 't', CF_VERSION_METADATA: { id: 'v1' } }, { fetchImpl });
    await ctx.ready;
    await r.fetch(new Request(`https://x/api/bridge/room/${ROOM}?role=host`));
    const host = pairs.at(-1);
    const claim = r.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    const open = r.fetch(new Request(`https://x/api/bridge/room/${ROOM}?role=guest`)); // queued behind the claim, so not awaited yet
    const guest = pairs.at(-1);
    const join = r.webSocketMessage(guest, JSON.stringify({ t: 'join', protocol: 1 }));
    await new Promise(res => setTimeout(res, 10));
    release();
    await Promise.all([claim, open, join]);
    expect(host.sent.map(m => m.t).slice(0, 2)).toEqual(['hello', 'join']);
  });

  it('leaves only the tombstone when Stop arrives while the claim mint is in flight', async () => {
    const { fetchImpl, release } = deferredFetch();
    const r = new BridgeRoom(ctx, { REALTIME_TURN_KEY_ID: 'k', REALTIME_TURN_KEY_API_TOKEN: 't', CF_VERSION_METADATA: { id: 'v1' } }, { fetchImpl });
    await ctx.ready;
    await r.fetch(new Request(`https://x/api/bridge/room/${ROOM}?role=host`));
    const host = pairs.at(-1);
    const claim = r.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    const stop = r.webSocketMessage(host, JSON.stringify({ t: 'close' }));
    await new Promise(res => setTimeout(res, 10));
    release();
    await Promise.all([claim, stop]);
    expectOnlyTombstone();
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('revoke'))).toBe(true);
  });

  it('keeps a stopped room closed across an eviction until its tombstone alarm removes it', async () => {
    const host = await connect('host');
    await room.webSocketMessage(host, JSON.stringify({ t: 'claim', hostToken: 'B'.repeat(43) }));
    await room.webSocketMessage(host, JSON.stringify({ t: 'close' }));
    expectOnlyTombstone();
    ctx.sockets.length = 0; // evicted; the stopped host's socket is gone
    const fetchImpl = okFetch();
    const again = new BridgeRoom(ctx, { REALTIME_TURN_KEY_ID: 'k', REALTIME_TURN_KEY_API_TOKEN: 't', CF_VERSION_METADATA: { id: 'v2' } }, { fetchImpl });
    await ctx.ready;
    await again.fetch(new Request(`https://x/api/bridge/room/${ROOM}?role=host`));
    const other = pairs.at(-1);
    await again.webSocketMessage(other, JSON.stringify({ t: 'claim', hostToken: 'C'.repeat(43) }));
    expect(other.sent).toEqual([{ t: 'error', code: 'room-gone' }]);
    expect(other.closed).toEqual({ code: 4002, reason: 'room-gone' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expectOnlyTombstone();
    vi.spyOn(Date, 'now').mockReturnValue(ctx.alarm);
    await again.alarm();
    expect(ctx.store.size).toBe(0);
    expect(ctx.alarm).toBe(null);
  });
});
