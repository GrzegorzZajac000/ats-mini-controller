// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAC_LABEL_CPACE2, MAC_LABEL_REOFFER } from '@/bridge/cpace';
import { JoinError, bridgeSocketUrl, guestIceServers } from '@/bridge/guest/signal';
import { joinRoom } from '@/bridge/guest/joinRoom';
import { CHANNELS, iceUfrag, verifySdpMac } from '@/bridge/rtc';
import { FakePeer, FakeSocket, PASSWORD, ROOM, TURN_SERVERS, createFakeHost, flush } from './fakes';

const running = [];
const deps = (extra = {}) => ({ WebSocketImpl: FakeSocket, PeerConnectionImpl: FakePeer, url: 'wss://x/api/bridge/room/r?role=guest', iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }], stepMs: 1000, connectMs: 1000, ...extra });

/** Start a join against a scripted host; returns the promise plus the fakes. */
async function start({ host = {}, password = PASSWORD, steps = [], tracks = [], signal, extra } = {}) {
  const fakeHost = createFakeHost(host);
  const own = new AbortController();
  running.push(own);
  signal?.addEventListener('abort', () => own.abort(), { once: true });
  signal = own.signal;
  const promise = joinRoom({ roomId: ROOM, password, onStep: s => steps.push(s), onTrack: s => tracks.push(s), signal, deps: deps(extra) });
  promise.catch(() => {});
  const socket = FakeSocket.instances.at(-1);
  fakeHost.attach(socket);
  socket.open();
  await flush();
  return { promise, socket, fakeHost, steps, tracks, peer: () => FakePeer.instances.at(-1) };
}

const kindOf = async promise => { try { await promise; return 'resolved'; } catch (e) { return e instanceof JoinError ? e.kind : `threw ${e}`; } };

beforeEach(() => { FakeSocket.instances = []; FakePeer.instances = []; });
afterEach(() => { running.splice(0).forEach(c => c.abort()); FakeSocket.instances = []; FakePeer.instances = []; });

describe('guest join', () => {
  it('builds the socket URL from the page origin and uses STUN unless the build says local ICE', () => {
    expect(bridgeSocketUrl(ROOM, { protocol: 'https:', host: 'atsminiradio.com' })).toBe(`wss://atsminiradio.com/api/bridge/room/${ROOM}?role=guest`);
    expect(bridgeSocketUrl(ROOM, { protocol: 'http:', host: 'localhost:3000' })).toBe(`ws://localhost:3000/api/bridge/room/${ROOM}?role=guest`);
    expect(guestIceServers(false)).toEqual([{ urls: ['stun:stun.cloudflare.com:3478'] }]);
    expect(guestIceServers(true)).toEqual([]);
  });

  it('runs CPace as the responder, sends a MAC’d offer, verifies the answer and connects', async () => {
    const run = await start({ host: { candidates: [{ t: 'cand', candidates: [{ candidate: 'candidate:1 1 udp 1 192.0.2.1 5000 typ relay', sdpMid: '0', sdpMLineIndex: 0 }] }] } });
    const pc = run.peer();
    expect(run.socket.sent[0]).toEqual({ t: 'join', protocol: 1 });
    const cpace2 = run.socket.sent.find(m => m.payload?.t === 'cpace2').payload;
    expect(Object.keys(cpace2).sort()).toEqual(['mac', 'sdp', 't', 'yGuest']);
    expect(pc.config).toEqual({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }], iceTransportPolicy: 'all', bundlePolicy: 'max-bundle', rtcpMuxPolicy: 'require' });
    expect(pc.transceivers).toEqual([{ kind: 'audio', init: { direction: 'recvonly' } }]);
    expect(pc.channels.state.options).toEqual({ id: CHANNELS.state.id, negotiated: true, ordered: false, maxRetransmits: 0 });
    expect(pc.remoteDescription).toEqual({ type: 'answer', sdp: expect.stringContaining('o=host') });
    expect(pc.added).toHaveLength(1);
    expect(run.tracks).toEqual([{ id: 'remote-stream' }]);
    pc.connect();
    pc.channels.ctl.receive({ t: 'session' });
    const link = await run.promise;
    expect(link.takeEarly()).toEqual({ ctl: [JSON.stringify({ t: 'session' })], state: [] });
    pc.channels.ctl.receive({ t: 'later' });
    expect(link.takeEarly().ctl).toEqual([]);
    expect(link.guestId).toBe('guestA0001');
    expect(link.ownTurn).toBe(null);
    expect(run.steps).toEqual(['server', 'password', 'radio']);
    expect(run.socket.closedWith).toEqual({ code: 1000, reason: 'connected' });
  });

  it('trickles its own candidates to the host in batches', async () => {
    const run = await start();
    run.peer().emitCandidate({ candidate: 'candidate:a', sdpMid: '0', sdpMLineIndex: 0 });
    run.peer().emitCandidate({ candidate: 'candidate:b', sdpMid: '0', sdpMLineIndex: 0 });
    run.peer().emitCandidate(null);
    await flush();
    const cands = run.socket.sent.filter(m => m.payload?.t === 'cand');
    expect(cands).toHaveLength(1);
    expect(cands[0].payload.candidates.map(c => c.candidate)).toEqual(['candidate:a', 'candidate:b']);
  });

  it('reports a wrong password with the host’s wait and opens no media', async () => {
    const run = await start({ password: 'wrong-password-123', host: { wrongRetry: 8 } });
    await expect(run.promise).rejects.toMatchObject({ kind: 'password', retryAfter: 8 });
    expect(run.peer().closed).toBe(true);
  });

  it('refuses an answer whose MAC does not verify with the host key', async () => {
    const run = await start({ host: { tamper: true } });
    expect(await kindOf(run.promise)).toBe('auth');
    expect(run.peer().remoteDescription).toBe(null);
  });

  it('treats a broken host share as a failed handshake, not a crash', async () => {
    const promise = joinRoom({ roomId: ROOM, password: PASSWORD, deps: deps() });
    const socket = FakeSocket.instances.at(-1);
    socket.onSend = msg => {
      if (msg.t !== 'join') return;
      socket.receive({ t: 'hello', version: 'v1', protocol: 1, guestId: 'guestA0001' });
      socket.receive({ t: 'from-host', payload: { t: 'cpace1', sid: 'AAAAAAAAAAAAAAAAAAAAAA', yHost: '_'.repeat(43) } });
    };
    socket.open();
    expect(await kindOf(promise)).toBe('auth');
  });

  it('maps the server’s refusals to their kinds', async () => {
    for (const [frame, kind] of [[{ t: 'rejected', reason: 'full', retryAfter: 30 }, 'full'], [{ t: 'rejected', reason: 'busy', retryAfter: 2 }, 'busy'], [{ t: 'rejected', reason: 'protocol' }, 'protocol'], [{ t: 'ended' }, 'ended'], [{ t: 'host-offline' }, 'hostOffline'], [{ t: 'error', code: 'turn-limit' }, 'failed']]) {
      const run = await start({ host: { reject: frame } });
      expect(await kindOf(run.promise)).toBe(kind);
    }
  });

  it('tells a socket that never opened from one that dropped mid-handshake', async () => {
    const never = joinRoom({ roomId: ROOM, password: PASSWORD, deps: deps() });
    FakeSocket.instances.at(-1).drop();
    expect(await kindOf(never)).toBe('server');
    const dropped = joinRoom({ roomId: ROOM, password: PASSWORD, deps: deps() });
    const socket = FakeSocket.instances.at(-1);
    socket.open();
    await flush();
    socket.drop();
    expect(await kindOf(dropped)).toBe('dropped');
  });

  it('times out when the host never answers', async () => {
    const promise = joinRoom({ roomId: ROOM, password: PASSWORD, deps: deps({ stepMs: 20 }) });
    FakeSocket.instances.at(-1).open();
    expect(await kindOf(promise)).toBe('timeout');
  });

  it('falls back to its own TURN with a MAC’d re-offer when ICE fails', async () => {
    const run = await start({ extra: { now: () => 1000 } });
    const pc = run.peer();
    pc.setState('failed');
    await flush();
    expect(run.socket.sent.map(m => m.t)).toContain('turn');
    expect(pc.config.iceServers).toEqual([{ urls: ['stun:stun.cloudflare.com:3478'] }, ...TURN_SERVERS]);
    const reoffer = run.socket.sent.find(m => m.payload?.t === 'reoffer');
    expect(reoffer.payload.sdp).toContain('restart');
    expect(pc.remoteDescription.sdp).toContain('a=restart');
    pc.connect();
    const link = await run.promise;
    expect(link.ownTurn).toEqual({ expiresAt: 1000 + 2 * 60 * 60 * 1000 });
  });

  it('re-offers with a fresh ICE ufrag, MAC’d as a re-offer (the host refuses a replayed offer)', async () => {
    const run = await start();
    const cpace2 = run.socket.sent.find(m => m.payload?.t === 'cpace2').payload;
    run.peer().setState('failed');
    await flush();
    const reoffer = run.socket.sent.find(m => m.payload?.t === 'reoffer').payload;
    expect(iceUfrag(reoffer.sdp)).not.toBe(null);
    expect(iceUfrag(reoffer.sdp)).not.toBe(iceUfrag(cpace2.sdp));
    const { keys, transcript } = run.fakeHost;
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_REOFFER, transcript, reoffer.sdp, reoffer.mac)).toBe(true);
    expect(verifySdpMac(keys.guestKey, MAC_LABEL_CPACE2, transcript, reoffer.sdp, reoffer.mac)).toBe(false);
    expect(run.peer().remoteDescription.sdp).toContain('a=restart');
  });

  it('re-offers only over its own open socket: one the room closed meanwhile makes the attempt “dropped”', async () => {
    const run = await start();
    run.socket.drop();
    run.peer().setState('failed');
    expect(await kindOf(run.promise)).toBe('dropped');
    expect(run.socket.sent.map(m => m.t)).not.toContain('turn');
    expect(run.peer().closed).toBe(true);
    expect(run.socket.readyState).toBe(3);
  });

  it('gives up with “failed” when the relay path does not connect either', async () => {
    const run = await start({ extra: { connectMs: 50 } });
    run.peer().setState('failed');
    await flush();
    expect(run.socket.sent.some(m => m.payload?.t === 'reoffer')).toBe(true);
    expect(await kindOf(run.promise)).toBe('failed');
  });

  it('stops at once on Cancel and closes what it opened', async () => {
    const controller = new AbortController();
    const run = await start({ signal: controller.signal });
    controller.abort();
    expect(await kindOf(run.promise)).toBe('cancelled');
    expect(run.peer().closed).toBe(true);
    expect(run.socket.readyState).toBe(3);
  });

  it('refuses a reanswer MAC’d with the wrong label and does not apply it', async () => {
    const run = await start({ host: { tamperReanswer: true } });
    const pc = run.peer();
    pc.setState('failed');
    await flush();
    expect(await kindOf(run.promise)).toBe('auth');
    expect(pc.remoteDescription.sdp).not.toContain('a=restart');
  });

  it('ends at once when the room says `ended` during the connect wait', async () => {
    const run = await start({ extra: { connectMs: 60000 } });
    run.socket.receive({ t: 'ended' });
    expect(await kindOf(run.promise)).toBe('ended');
    expect(run.peer().closed).toBe(true);
  });

  it('leaves no timer and sends nothing more when cancelled during the connect wait', async () => {
    vi.useFakeTimers();
    try {
      const controller = new AbortController();
      const run = await start({ signal: controller.signal, extra: { connectMs: 60000 } });
      run.peer().emitCandidate({ candidate: 'candidate:late', sdpMid: '0', sdpMLineIndex: 0 });
      const sentBefore = run.socket.sent.length;
      controller.abort();
      expect(await kindOf(run.promise)).toBe('cancelled');
      expect(run.socket.sent.length).toBe(sentBefore);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('cancels at an earlier step and refuses an already-aborted signal', async () => {
    const controller = new AbortController();
    const promise = joinRoom({ roomId: ROOM, password: PASSWORD, signal: controller.signal, deps: deps() });
    FakeSocket.instances.at(-1).open();
    await flush();
    controller.abort();
    expect(await kindOf(promise)).toBe('cancelled');
    expect(FakeSocket.instances.at(-1).readyState).toBe(3);
    const aborted = new AbortController(); aborted.abort();
    expect(await kindOf(joinRoom({ roomId: ROOM, password: PASSWORD, signal: aborted.signal, deps: deps() }))).toBe('cancelled');
  });

  it('turns a constructor error into “server” and a malformed room id into “failed” (the closest existing kind)', async () => {
    class Throwing { constructor() { throw new Error('SecurityError'); } }
    expect(await kindOf(joinRoom({ roomId: ROOM, password: PASSWORD, deps: deps({ WebSocketImpl: Throwing }) }))).toBe('server');
    expect(await kindOf(joinRoom({ roomId: 'nope', password: PASSWORD, deps: deps() }))).toBe('failed');
  });

  it('fails when the own TURN reply carries an error or no turn URL, or the room answers turn-limit', async () => {
    for (const [turnReply, kind] of [
      [{ t: 'turn', iceServers: TURN_SERVERS, turnError: 'missing-secrets' }, 'failed'],
      [{ t: 'turn', iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] }, 'failed'],
      [{ t: 'error', code: 'turn-limit' }, 'failed'],
    ]) {
      const run = await start({ host: { turnReply } });
      run.peer().setState('failed');
      await flush();
      expect(await kindOf(run.promise)).toBe(kind);
      expect(run.socket.sent.some(m => m.payload?.t === 'reoffer')).toBe(false);
    }
  });

  it('stamps the own-TURN expiry when the credentials arrive', async () => {
    let t = 1000;
    const run = await start({ extra: { now: () => t, connectMs: 1000 } });
    run.peer().setState('failed');
    await flush();
    t = 999999;
    run.peer().connect();
    expect((await run.promise).ownTurn).toEqual({ expiresAt: 1000 + 2 * 60 * 60 * 1000 });
  });

  it('fails fast when the restart offer brings no fresh ICE ufrag', async () => {
    const run = await start();
    const pc = run.peer();
    const original = pc.createOffer.bind(pc);
    pc.createOffer = async options => { const o = await original(options); return options?.iceRestart ? { ...o, sdp: o.sdp.replace(/ice-ufrag:guest\d+/, 'ice-ufrag:guest1') } : o; };
    pc.setState('failed');
    await flush();
    expect(await kindOf(run.promise)).toBe('failed');
    expect(run.socket.sent.some(m => m.payload?.t === 'reoffer')).toBe(false);
  });
});
