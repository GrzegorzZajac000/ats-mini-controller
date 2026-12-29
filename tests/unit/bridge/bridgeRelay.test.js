// @vitest-environment node
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBridgeRelay, isBridgeSocket } from '../../../e2e/support/bridgeRelay.mjs';
import { HOST_GRACE_MS, MAX_INVALID_MESSAGES } from '@/bridge/protocol';
import { ROOM_TOMBSTONE_MS } from '@/bridge/server/roomCore';

// The Playwright relay runs the real RoomCore; these pin that it drives it
// the way BridgeRoom does, so an e2e failure means the app, not the relay.

const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
const TOKEN = 'h'.repeat(43);
const tick = () => new Promise(resolve => setImmediate(resolve));

class FakeRoute {
  constructor(path, { onSend } = {}) { this.href = `ws://127.0.0.1:3100${path}`; this.sent = []; this.closedWith = null; this.onSend = onSend; }
  url() { return this.href; }
  send(text) { const msg = JSON.parse(text); this.sent.push(msg); this.onSend?.(msg, this); }
  close(options) { this.closedWith = options; return Promise.resolve(); }
  onMessage(handler) { this.messageHandler = handler; }
  onClose(handler) { this.closeHandler = handler; }
  say(msg) { this.messageHandler(JSON.stringify(msg)); }
  hangUp(code = 1000) { this.closeHandler(code, ''); }
  last(t) { return this.sent.filter(m => m.t === t).at(-1); }
}

let relay;
afterEach(() => { relay?.dispose(); vi.useRealTimers(); vi.restoreAllMocks(); });

function open(role, options, path = `/api/bridge/room/${ROOM}?role=${role}`) {
  const route = new FakeRoute(path, options);
  relay.connect(route);
  return route;
}
function claimedHost() {
  const host = open('host');
  host.say({ t: 'claim', hostToken: TOKEN });
  return host;
}
function joinedGuest(host) {
  const guest = open('guest');
  guest.say({ t: 'join', protocol: 1 });
  return { guest, guestId: host.last('join').guestId };
}

describe('the e2e bridge relay', () => {
  it('answers a claim with hello: the relay version, protocol 1, no ICE servers', () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    expect(host.sent).toEqual([{ t: 'hello', version: 'e2e-1', protocol: 1, iceServers: [] }]);
    expect(relay.room(ROOM).state.tokenHash).toBe(createHash('sha256').update(TOKEN).digest('hex'));
    expect(relay.roomId()).toBe(ROOM);
    expect(relay.frames('in', 'claim')).toHaveLength(1);
  });

  it('introduces a guest and relays the handshake both ways', () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    const { guest, guestId } = joinedGuest(host);
    expect(guest.sent[0]).toEqual({ t: 'hello', version: 'e2e-1', protocol: 1, guestId });
    expect(guestId).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(host.last('join')).toEqual({ t: 'join', guestId, protocol: 1 });
    host.say({ t: 'to', guestId, payload: { t: 'cpace1', sid: 'c2lk', yHost: 'eUg' } });
    expect(guest.last('from-host')).toEqual({ t: 'from-host', payload: { t: 'cpace1', sid: 'c2lk', yHost: 'eUg' } });
    guest.say({ t: 'to-host', payload: { t: 'cand', candidates: [] } });
    expect(host.last('from')).toEqual({ t: 'from', guestId, payload: { t: 'cand', candidates: [] } });
  });

  it('admits, and tells the host when an admitted guest hangs up', async () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    const { guest, guestId } = joinedGuest(host);
    host.say({ t: 'admit', guestId });
    expect(guest.last('admitted')).toEqual({ t: 'admitted' });
    guest.hangUp(1000);
    expect(host.last('left')).toEqual({ t: 'left', guestId });
    expect(relay.log.filter(e => e.dir === 'close')).toEqual([expect.objectContaining({ role: 'guest', by: 'page', code: 1000 })]);
  });

  it('closes a rejected guest with 4006 after telling it why', async () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    const { guest, guestId } = joinedGuest(host);
    host.say({ t: 'reject', guestId, reason: 'password', retryAfter: 2 });
    expect(guest.last('rejected')).toEqual({ t: 'rejected', reason: 'password', retryAfter: 2 });
    expect(guest.closedWith).toEqual({ code: 4006, reason: 'password' });
  });

  it('refuses a malformed room id or role at once with 1006, like a failed upgrade', () => {
    relay = createBridgeRelay();
    expect(open('host', undefined, '/api/bridge/room/short?role=host').closedWith).toEqual({ code: 1006, reason: '' });
    expect(open('admin').closedWith).toEqual({ code: 1006, reason: '' });
    expect(relay.frames('refused')).toHaveLength(2);
    expect(isBridgeSocket(new URL('ws://127.0.0.1:3100/api/bridge/room/x'))).toBe(true);
    expect(isBridgeSocket(new URL('ws://127.0.0.1:3100/api/eibi'))).toBe(false);
  });

  it('Stop ends the room: guests are told, TURN is revoked, later joins get ended', async () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    const { guest } = joinedGuest(host);
    host.say({ t: 'close' });
    expect(guest.last('ended')).toEqual({ t: 'ended' });
    expect(guest.closedWith).toEqual({ code: 4002, reason: 'ended' });
    expect(host.closedWith).toEqual({ code: 1000, reason: 'stopped' });
    await tick();
    // Only a tombstone is left, until its alarm 30 days on (the one-session rule).
    const { stored, alarmAt, revoked, state } = relay.room(ROOM);
    expect({ revoked, closed: state.closed, tokenHash: state.tokenHash }).toEqual({ revoked: 1, closed: true, tokenHash: null });
    expect(stored).toEqual({ closed: true, endedAt: expect.any(Number) });
    expect(alarmAt).toBe(stored.endedAt + ROOM_TOMBSTONE_MS);
    const late = open('guest');
    late.say({ t: 'join', protocol: 1 });
    expect(late.sent).toEqual([{ t: 'ended' }]);
  });

  it('wipes the tombstone when its alarm comes due on the relay clock', async () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    host.say({ t: 'close' });
    await tick();
    relay.advance(ROOM_TOMBSTONE_MS);
    expect(relay.room(ROOM)).toMatchObject({ stored: null, alarmAt: null });
  });

  it('a dropped host reclaims within the grace period and keeps the room', async () => {
    relay = createBridgeRelay();
    claimedHost();
    relay.dropHost(ROOM);
    await tick();
    expect(relay.room(ROOM).alarmAt).toBeGreaterThan(relay.now() + HOST_GRACE_MS - 1000);
    const back = open('host');
    back.say({ t: 'reclaim', hostToken: TOKEN });
    expect(back.sent).toEqual([{ t: 'hello', version: 'e2e-1', protocol: 1, iceServers: [] }]);
    expect(relay.room(ROOM).alarmAt).toBeNull();
  });

  it('ends the room when the grace period runs out on the relay clock', async () => {
    relay = createBridgeRelay();
    claimedHost();
    relay.dropHost(ROOM);
    await tick();
    relay.advance(HOST_GRACE_MS);
    expect(relay.room(ROOM)).toMatchObject({ revoked: 1, state: { closed: true } });
    const back = open('host');
    back.say({ t: 'reclaim', hostToken: TOKEN });
    expect(back.sent).toEqual([{ t: 'error', code: 'room-gone' }]);
    expect(back.closedWith).toEqual({ code: 4002, reason: 'room-gone' });
  });

  it('a deploy with a drop closes every socket with 1006 and the new code keeps the room', async () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    const { guest } = joinedGuest(host);
    relay.redeploy({ version: 'e2e-2', drop: true });
    expect(host.closedWith).toEqual({ code: 1006, reason: '' });
    expect(guest.closedWith).toEqual({ code: 1006, reason: '' });
    await tick();
    const back = open('host');
    back.say({ t: 'reclaim', hostToken: TOKEN });
    expect(back.sent).toEqual([{ t: 'hello', version: 'e2e-2', protocol: 1, iceServers: [] }]);
  });

  it('a deploy without a drop keeps the sockets; only a new hello shows the version', () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    relay.redeploy({ version: 'e2e-2', drop: false });
    expect(host.closedWith).toBeNull();
    const { guest } = joinedGuest(host);
    expect(guest.sent[0]).toMatchObject({ t: 'hello', version: 'e2e-2' });
    expect(host.sent.filter(m => m.t === 'hello')).toHaveLength(1);
  });

  it('passes turnError to the host hello and to an admitted guest asking for TURN', () => {
    relay = createBridgeRelay({ turnError: 'missing-secrets' });
    const host = claimedHost();
    expect(host.sent[0]).toEqual({ t: 'hello', version: 'e2e-1', protocol: 1, iceServers: [], turnError: 'missing-secrets' });
    const { guest, guestId } = joinedGuest(host);
    host.say({ t: 'admit', guestId });
    guest.say({ t: 'turn' });
    expect(guest.last('turn')).toEqual({ t: 'turn', iceServers: [], turnError: 'missing-secrets' });
  });

  it('refuses new sockets of a role until accept(), as an unreachable Worker would', () => {
    relay = createBridgeRelay();
    relay.refuse('host');
    expect(open('host').closedWith).toEqual({ code: 1006, reason: '' });
    relay.accept('host');
    expect(claimedHost().sent[0]).toMatchObject({ t: 'hello' });
  });

  it('dispose() clears a pending grace alarm', async () => {
    relay = createBridgeRelay();
    claimedHost();
    relay.dropHost(ROOM);
    await tick();
    expect(relay.room(ROOM).alarmAt).not.toBeNull();
    relay.dispose();
    expect(relay.room(ROOM)).toBeNull();
  });
});

describe('the relay\'s browserless peers and holds', () => {
  it('a virtual host claims the room and sees joins; a virtual guest joins', () => {
    relay = createBridgeRelay();
    const joins = [];
    const host = relay.virtualHost(ROOM, { onJoin: guestId => joins.push(guestId) });
    expect(host.sent[0]).toMatchObject({ t: 'hello', version: 'e2e-1' });
    const guest = relay.virtualGuest(ROOM);
    expect(guest.sent[0]).toMatchObject({ t: 'hello', guestId: joins[0] });
    expect(joins).toHaveLength(1);
  });

  it('ten admitted virtual guests fill the room: the next join is refused as full', () => {
    relay = createBridgeRelay();
    relay.virtualHost(ROOM, { onJoin: (guestId, host) => host.say({ t: 'admit', guestId }) });
    for (let i = 0; i < 10; i += 1) expect(relay.virtualGuest(ROOM).sent.at(-1)).toEqual({ t: 'admitted' });
    const late = relay.virtualGuest(ROOM);
    expect(late.sent).toEqual([{ t: 'rejected', reason: 'full', retryAfter: 30 }]);
    expect(late.closedWith).toEqual({ code: 4006, reason: 'full' });
  });

  it('a virtual host refusing the protocol reaches the guest as rejected: protocol', () => {
    relay = createBridgeRelay();
    relay.virtualHost(ROOM, { onJoin: (guestId, host) => host.say({ t: 'reject', guestId, reason: 'protocol' }) });
    const guest = relay.virtualGuest(ROOM);
    expect(guest.sent.at(-1)).toEqual({ t: 'rejected', reason: 'protocol' });
  });

  it('a virtual host that hangs up leaves the room in its grace period: joins get host-offline', async () => {
    relay = createBridgeRelay();
    relay.virtualHost(ROOM).hangUp();
    const guest = relay.virtualGuest(ROOM);
    expect(guest.sent).toEqual([{ t: 'host-offline' }]);
    expect(guest.closedWith).toEqual({ code: 4005, reason: 'host-offline' });
  });

  it('holds matching frames until release, in order', () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    const held = relay.hold(({ role, msg }) => role === 'guest' && msg?.t === 'join');
    const guest = open('guest');
    guest.say({ t: 'join', protocol: 1 });
    expect(held.count).toBe(1);
    expect(host.last('join')).toBeUndefined();
    held.release();
    expect(host.last('join')).toMatchObject({ t: 'join', protocol: 1 });
    expect(guest.sent[0]).toMatchObject({ t: 'hello' });
  });
});

describe('the relay\'s deploy and clock fidelity', () => {
  it('a drop deploy keeps the durable alarm: a grace running across it still ends the room', async () => {
    relay = createBridgeRelay();
    claimedHost();
    relay.dropHost(ROOM);
    await tick();
    relay.redeploy({ version: 'e2e-2', drop: true });
    expect(relay.room(ROOM).alarmAt).not.toBeNull();
    relay.advance(HOST_GRACE_MS);
    const late = open('guest');
    late.say({ t: 'join', protocol: 1 });
    expect(late.sent).toEqual([{ t: 'ended' }]);
    const back = open('host');
    back.say({ t: 'reclaim', hostToken: TOKEN });
    expect(back.sent).toEqual([{ t: 'error', code: 'room-gone' }]);
  });

  it('a hibernated deploy rebuilds the core from the attachments: a later guest still reaches the host', () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    relay.redeploy({ version: 'e2e-2', drop: false });
    const { guest, guestId } = joinedGuest(host);
    expect(host.last('join')).toEqual({ t: 'join', guestId, protocol: 1 });
    host.say({ t: 'admit', guestId });
    expect(guest.last('admitted')).toEqual({ t: 'admitted' });
  });

  it('never hands setTimeout a delay Node would cut to 1 ms (the 30-day tombstone alarm)', async () => {
    const spy = vi.spyOn(globalThis, 'setTimeout');
    relay = createBridgeRelay();
    claimedHost().say({ t: 'close' });
    await tick();
    expect(relay.room(ROOM).alarmAt).not.toBeNull();
    for (const [, delay] of spy.mock.calls) expect(delay ?? 0).toBeLessThanOrEqual(2 ** 31 - 1);
  });

  it('dispose() is terminal: no timer is pending, and a late close echo arms nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    relay = createBridgeRelay();
    claimedHost();
    relay.dropHost(ROOM);
    expect(vi.getTimerCount()).toBe(0); // the grace alarm waits for the close echo
    relay.dispose();
    await tick();
    expect(vi.getTimerCount()).toBe(0);
    const route = new FakeRoute(`/api/bridge/room/${ROOM}?role=host`);
    relay.connect(route);
    expect(route.sent).toEqual([]);
  });

  it('a disposed relay has no pending timer even with an armed alarm', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    relay = createBridgeRelay();
    claimedHost();
    relay.dropHost(ROOM);
    await tick();
    expect(vi.getTimerCount()).toBe(1);
    relay.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('releasing a hold twice leaves the other holds in place', () => {
    relay = createBridgeRelay();
    const host = claimedHost();
    const first = relay.hold(({ msg }) => msg?.t === 'claim');
    const second = relay.hold(({ role, msg }) => role === 'guest' && msg?.t === 'join');
    first.release();
    first.release();
    open('guest').say({ t: 'join', protocol: 1 });
    expect(second.count).toBe(1);
    expect(host.last('join')).toBeUndefined();
  });

  it('runs a virtual peer\'s answer after the batch that woke it, not nested in it', () => {
    relay = createBridgeRelay();
    relay.virtualHost(ROOM, { onJoin: (guestId, host) => host.say({ t: 'admit', guestId }) });
    const guest = relay.virtualGuest(ROOM);
    const outs = relay.log.filter(e => e.dir === 'out');
    const admitted = outs.findIndex(e => e.msg.t === 'admitted');
    const hello = outs.findIndex(e => e.role === 'guest' && e.msg.t === 'hello');
    expect(hello).toBeGreaterThan(-1);
    expect(admitted).toBeGreaterThan(hello);
    expect(guest.sent.map(m => m.t)).toEqual(['hello', 'admitted']);
  });

  it('a partial advance() keeps the real timer in step with the relay clock', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    relay = createBridgeRelay();
    claimedHost();
    relay.dropHost(ROOM);
    await tick();
    relay.advance(60_000);
    expect(relay.room(ROOM).revoked).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(relay.room(ROOM)).toMatchObject({ revoked: 1, state: { closed: true } });
    relay.advance(60_000);
    expect(relay.room(ROOM).revoked).toBe(1);
  });

  it('a hibernated deploy rebuilds the core: the per-socket invalid counter starts again, as in BridgeRoom on wake', () => {
    relay = createBridgeRelay();
    const host = open('host');
    host.say({ t: 'claim', hostToken: TOKEN });
    const guest = open('guest');
    for (let i = 0; i < MAX_INVALID_MESSAGES - 1; i += 1) guest.say({ t: 'to-host', payload: {} });
    expect(guest.closedWith).toBeNull();
    relay.redeploy({ version: 'e2e-2', drop: false });
    guest.say({ t: 'to-host', payload: {} }); // production: the counter is 1 again, not MAX
    expect(guest.closedWith).toBeNull();
    for (let i = 0; i < MAX_INVALID_MESSAGES - 2; i += 1) guest.say({ t: 'to-host', payload: {} });
    expect(guest.closedWith).toBeNull();
    guest.say({ t: 'to-host', payload: {} });
    expect(guest.closedWith).toMatchObject({ code: 4003 });
  });

  it('runs a frame answered from inside onFrame after the rest of the batch that produced it', async () => {
    relay = createBridgeRelay();
    const first = open('host');
    first.say({ t: 'claim', hostToken: TOKEN });
    open('guest').say({ t: 'join', protocol: 1 });
    first.hangUp(1006); // the pending guest is dropped while the host is away: awayDrops = [guestId]
    await tick();
    const back = open('host', { onSend: (msg, route) => { if (msg.t === 'hello') route.say({ t: 'turn-refresh' }); } });
    back.say({ t: 'reclaim', hostToken: TOKEN });
    expect(back.sent.map(m => m.t)).toEqual(['hello', 'left', 'error']);
  });
});
