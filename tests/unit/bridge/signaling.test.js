// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKOFF_MAX_MS, backoffDelay, createHostSignaling, HELLO_TIMEOUT_MS, MAX_INBOUND_CHARS, signalingUrl, STABLE_ONLINE_MS } from '@/bridge/host/signaling';
import { HOST_GRACE_MS, MAX_SIGNAL_BYTES } from '@/bridge/protocol';

class FakeSocket {
  static all = [];
  constructor(url) { this.url = url; this.sent = []; this.readyState = 0; this.closedWith = null; FakeSocket.all.push(this); }
  open() { this.readyState = 1; this.onopen?.(); }
  receive(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close(code) { this.readyState = 3; this.closedWith = code; }
}
const last = () => FakeSocket.all.at(-1);
const TOKEN = 'T'.repeat(43);
let clock;
let statuses;
let hellos;
let messages;
let sig;

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  clock = 0;
  statuses = [];
  hellos = [];
  messages = [];
  sig = createHostSignaling({
    url: 'wss://atsminiradio.com/api/bridge/room/R?role=host', hostToken: TOKEN, WebSocketImpl: FakeSocket,
    now: () => clock, random: () => 1,
    onStatus: s => statuses.push(s.status), onHello: h => hellos.push(h), onMessage: m => messages.push(m),
  });
});
afterEach(() => vi.useRealTimers());

async function online(version = 'v1') {
  const started = sig.start();
  last().open();
  last().receive({ t: 'hello', version, protocol: 1, iceServers: [{ urls: 'stun:x' }] });
  return started;
}

describe('host signaling', () => {
  it('builds the room URL for https and http pages', () => {
    expect(signalingUrl('https://atsminiradio.com', 'Usxh8pRpCcE4iSik0cXOTw')).toBe('wss://atsminiradio.com/api/bridge/room/Usxh8pRpCcE4iSik0cXOTw?role=host');
    expect(signalingUrl('http://localhost:8787', 'x')).toBe('ws://localhost:8787/api/bridge/room/x?role=host');
  });

  it('backs off 1 s → 30 s with jitter', () => {
    expect([0, 1, 2, 4, 5, 9].map(a => backoffDelay(a, () => 1))).toEqual([1000, 2000, 4000, 16000, 30000, 30000]);
    expect(backoffDelay(0, () => 0)).toBe(500);
  });

  it('claims, goes online at hello and hands over the ICE servers', async () => {
    expect(await online()).toEqual({ ok: true });
    expect(last().sent).toEqual([{ t: 'claim', hostToken: TOKEN }]);
    expect(statuses).toEqual(['connecting', 'online']);
    expect(hellos[0]).toEqual({ version: 'v1', iceServers: [{ urls: 'stun:x' }], turnError: null, first: true, versionChanged: false });
    expect(sig.send({ t: 'admit', guestId: 'g' })).toBe(true);
    last().receive({ t: 'join', guestId: 'g', protocol: 1 });
    expect(messages).toEqual([{ t: 'join', guestId: 'g', protocol: 1 }]);
  });

  it('after a drop reconnects, reclaims, and reports a version change only then', async () => {
    await online('v1');
    clock += STABLE_ONLINE_MS;
    last().drop(1006);
    expect(statuses.at(-1)).toBe('reconnecting');
    expect(sig.send({ t: 'turn-refresh' })).toBe(false);
    vi.advanceTimersByTime(1000);
    last().open();
    expect(last().sent).toEqual([{ t: 'reclaim', hostToken: TOKEN }]);
    last().receive({ t: 'hello', version: 'v2', protocol: 1, iceServers: [] });
    expect(hellos.at(-1)).toMatchObject({ first: false, versionChanged: true, version: 'v2' });
    clock += STABLE_ONLINE_MS;
    last().drop(1006);
    vi.advanceTimersByTime(1000);
    last().open();
    last().receive({ t: 'hello', version: 'v2', protocol: 1, iceServers: [] });
    expect(hellos.at(-1)).toMatchObject({ versionChanged: false });
  });

  it('keeps trying through the grace period, then calls the room expired', async () => {
    await online();
    last().drop(1006);
    for (let i = 0; i < 6; i += 1) {
      clock += 20_000;
      vi.advanceTimersByTime(30_000);
      last().drop(1006);
    }
    expect(clock).toBeGreaterThanOrEqual(HOST_GRACE_MS);
    expect(statuses.at(-1)).toBe('expired');
    const sockets = FakeSocket.all.length;
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all.length).toBe(sockets);
  });

  it('ends on room-gone, room-taken and the room’s own fatal close codes', async () => {
    await online();
    last().drop(1006);
    vi.advanceTimersByTime(1000);
    last().open();
    last().receive({ t: 'error', code: 'room-gone' });
    expect(statuses.at(-1)).toBe('expired');
    const taken = [];
    const third = createHostSignaling({ url: 'u', hostToken: TOKEN, WebSocketImpl: FakeSocket, onStatus: s => taken.push(s.status) });
    const thirdStart = third.start();
    last().open();
    last().receive({ t: 'error', code: 'room-taken' });
    expect(taken.at(-1)).toBe('failed');
    expect(await thirdStart).toEqual({ ok: false, reason: 'failed' });
    const other = createHostSignaling({ url: 'u', hostToken: TOKEN, WebSocketImpl: FakeSocket, onStatus: s => statuses.push(s.status) });
    const started = other.start();
    last().open();
    last().drop(4001);
    expect(await started).toEqual({ ok: false, reason: 'failed' });
    for (const [code, status] of [[4000, 'failed'], [4002, 'expired']]) {
      const seen = [];
      createHostSignaling({ url: 'u', hostToken: TOKEN, WebSocketImpl: FakeSocket, onStatus: s => seen.push(s.status) }).start();
      last().open();
      last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
      last().drop(code);
      expect(seen.at(-1)).toBe(status);
    }
  });

  it('waits the longest backoff after the room refused its frames (4003, 4007), and the third such close ends it', async () => {
    await online();
    const sockets = FakeSocket.all.length;
    last().drop(4003);
    expect(statuses.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(BACKOFF_MAX_MS - 1);
    expect(FakeSocket.all.length).toBe(sockets);
    vi.advanceTimersByTime(1);
    last().open();
    expect(last().sent).toEqual([{ t: 'reclaim', hostToken: TOKEN }]);
    last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
    last().drop(4007);
    vi.advanceTimersByTime(BACKOFF_MAX_MS);
    last().open();
    last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
    expect(statuses.at(-1)).toBe('online');
    last().drop(4003);
    expect(statuses.at(-1)).toBe('failed');
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all.length).toBe(sockets + 2);
  });

  it('treats every other close as a drop: the guest-only codes never end a host', async () => {
    await online();
    for (const code of [4004, 4005, 4006, 1000]) {
      clock += STABLE_ONLINE_MS;
      last().drop(code);
      expect(statuses.at(-1)).toBe('reconnecting');
      vi.advanceTimersByTime(1000);
      last().open();
      last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
    }
    expect(statuses.at(-1)).toBe('online');
  });

  it('fails the start when no hello comes in time', async () => {
    const started = sig.start();
    last().drop(1006);
    vi.advanceTimersByTime(HELLO_TIMEOUT_MS);
    expect(await started).toEqual({ ok: false, reason: 'failed' });
  });

  it('close() tells the room to end and never reconnects', async () => {
    await online();
    const sock = last();
    sig.close();
    expect(sock.sent.at(-1)).toEqual({ t: 'close' });
    expect(sock.closedWith).toBe(1000);
    sock.drop(1000);
    vi.advanceTimersByTime(60_000);
    expect(FakeSocket.all.length).toBe(1);
    expect(statuses.at(-1)).toBe('closed');
  });

  it('passes other server errors on without ending', async () => {
    await online();
    last().receive({ t: 'error', code: 'turn-limit' });
    expect(messages).toEqual([{ t: 'error', code: 'turn-limit' }]);
    expect(statuses.at(-1)).toBe('online');
  });

  it('ignores junk frames from the server, and nothing longer than the room can relay', async () => {
    await online();
    last().onmessage({ data: 'not json' });
    last().onmessage({ data: '42' });
    last().onmessage({ data: new ArrayBuffer(8) });
    expect(messages).toEqual([]);
    // The largest `to-host` a guest may send, relayed as `from` with its guest id, still passes.
    const payload = { t: 'cpace2', sdp: 'x'.repeat(MAX_SIGNAL_BYTES - 49) };
    expect(JSON.stringify({ t: 'to-host', payload })).toHaveLength(MAX_SIGNAL_BYTES);
    const relayed = { t: 'from', guestId: 'Ab3dEf7hIj0kLm1n', payload };
    last().receive(relayed);
    last().receive({ t: 'from', guestId: 'Ab3dEf7hIj0kLm1n', payload: { t: 'cand', pad: 'x'.repeat(MAX_INBOUND_CHARS) } });
    expect(messages).toEqual([relayed]);
  });

  it('backs off exponentially when sockets die soon after each hello, and the grace still ends it', async () => {
    await online();
    const helloAndDrop = () => {
      last().open();
      last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
      clock += 100;
      last().drop(1006);
    };
    last().drop(1006);
    let waited = 0;
    for (const delay of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
      const sockets = FakeSocket.all.length;
      vi.advanceTimersByTime(delay - 1);
      expect(FakeSocket.all.length).toBe(sockets);
      vi.advanceTimersByTime(1);
      expect(FakeSocket.all.length).toBe(sockets + 1);
      clock += delay;
      waited += delay;
      helloAndDrop();
    }
    expect(waited).toBeLessThan(HOST_GRACE_MS);
    expect(statuses.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(BACKOFF_MAX_MS);
    clock += HOST_GRACE_MS;
    last().drop(1006);
    expect(statuses.at(-1)).toBe('expired');
  });

  it('a socket that stayed online long enough resets the backoff', async () => {
    await online();
    last().drop(1006);
    vi.advanceTimersByTime(1000);
    last().open();
    last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
    last().drop(1006); // unstable: next wait is 2 s
    const sockets = FakeSocket.all.length;
    vi.advanceTimersByTime(1999);
    expect(FakeSocket.all.length).toBe(sockets);
    vi.advanceTimersByTime(1);
    last().open();
    last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
    clock += STABLE_ONLINE_MS;
    last().drop(1006);
    const after = FakeSocket.all.length;
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all.length).toBe(after + 1);
  });

  it('drops a reconnect socket that never gets a hello, and the grace still ends the session', async () => {
    await online();
    last().drop(1006);
    vi.advanceTimersByTime(1000);
    const stuck = last();
    stuck.open();
    clock += HOST_GRACE_MS;
    vi.advanceTimersByTime(HELLO_TIMEOUT_MS);
    expect(stuck.readyState).toBe(3);
    expect(statuses.at(-1)).toBe('expired');
  });

  it('retries after a stuck reconnect socket while the grace lasts', async () => {
    await online();
    last().drop(1006);
    vi.advanceTimersByTime(1000);
    const sockets = FakeSocket.all.length;
    last().open();
    vi.advanceTimersByTime(HELLO_TIMEOUT_MS);
    expect(statuses.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(2000);
    expect(FakeSocket.all.length).toBe(sockets + 1);
  });

  it('close() right after the claim went out still tells the room to end', () => {
    sig.start();
    const sock = last();
    sock.open();
    sig.close();
    expect(sock.sent).toEqual([{ t: 'claim', hostToken: TOKEN }, { t: 'close' }]);
    expect(sock.closedWith).toBe(1000);
  });

  it('a WebSocket constructor that throws is a drop: start() retries with backoff instead of rejecting, and a reconnect does too', async () => {
    let throws = 1;
    class Flaky extends FakeSocket {
      constructor(url) { if (throws > 0) { throws -= 1; throw new SyntaxError('blocked'); } super(url); }
    }
    const flaky = createHostSignaling({ url: 'u', hostToken: TOKEN, WebSocketImpl: Flaky, now: () => clock, random: () => 1, onStatus: s => statuses.push(s.status) });
    const started = flaky.start();
    expect(FakeSocket.all).toHaveLength(0);
    expect(statuses.at(-1)).toBe('connecting');
    vi.advanceTimersByTime(1000);
    expect(FakeSocket.all).toHaveLength(1);
    last().open();
    last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
    expect(await started).toEqual({ ok: true });
    // Online, then a drop whose reconnect throws twice: still reconnecting, backing off, then back.
    throws = 2;
    last().drop(1006);
    expect(statuses.at(-1)).toBe('reconnecting');
    // The backoff goes on growing across the throws (2 s, 4 s, 8 s here: the socket had not been stable).
    vi.advanceTimersByTime(2000 + 4000 + 8000 - 1);
    expect(FakeSocket.all).toHaveLength(1);
    expect(statuses.at(-1)).toBe('reconnecting');
    vi.advanceTimersByTime(1);
    expect(FakeSocket.all).toHaveLength(2);
    last().open();
    expect(last().sent).toEqual([{ t: 'reclaim', hostToken: TOKEN }]);
    last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] });
    expect(statuses.at(-1)).toBe('online');
  });

  it('a WebSocket constructor that always throws ends start() as failed at the hello deadline', async () => {
    class Broken { constructor() { throw new SyntaxError('blocked'); } }
    const broken = createHostSignaling({ url: 'u', hostToken: TOKEN, WebSocketImpl: Broken, now: () => clock, random: () => 1 });
    const started = broken.start();
    vi.advanceTimersByTime(HELLO_TIMEOUT_MS);
    expect(await started).toEqual({ ok: false, reason: 'failed' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('settles start() even when a callback throws', async () => {
    const throwing = createHostSignaling({ url: 'u', hostToken: TOKEN, WebSocketImpl: FakeSocket, onHello: () => { throw new Error('boom'); } });
    const started = throwing.start();
    last().open();
    expect(() => last().receive({ t: 'hello', version: 'v1', protocol: 1, iceServers: [] })).toThrow('boom');
    expect(await started).toEqual({ ok: true });
    const failing = createHostSignaling({ url: 'u', hostToken: TOKEN, WebSocketImpl: FakeSocket, onStatus: s => { if (s.status === 'failed') throw new Error('boom'); } });
    const failed = failing.start();
    last().open();
    expect(() => last().drop(4001)).toThrow('boom');
    expect(await failed).toEqual({ ok: false, reason: 'failed' });
  });
});
