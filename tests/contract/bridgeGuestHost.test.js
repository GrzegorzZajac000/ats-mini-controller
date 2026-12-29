// @vitest-environment node
// Cross-side wire contract: the guest (createGuestSession / joinRoom) against
// the REAL host (createHostSession + createHostSignaling + createGuestPeer)
// through the REAL RoomCore, with fake peer connections on both sides. Pins
// that the two halves agree on the handshake (MACs, admit order), the ctl and
// state frames (session, lease, slots, firmware-string status frames), intents
// and their refusal reasons, the ctl ICE restart, the own-TURN room re-offer,
// and Stop / kick / control-off.
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createRoomCore } from '@/bridge/server/roomCore';
import { createHostSession } from '@/bridge/host/hostSession';
import { createHostSignaling } from '@/bridge/host/signaling';
import { createGuestPeer } from '@/bridge/host/guestPeer';
import { createGuestSession } from '@/bridge/guest/guestSession';
import { joinRoom } from '@/bridge/guest/joinRoom';
import { leaseOf } from '@/bridge/guest/listenerModel';
import { JoinError } from '@/bridge/guest/signal';
import { newHostToken, newRoomId } from '@/bridge/protocol';
import { toBase64url, randomBytes } from '@/bridge/bytes';
import { FakePeerConnection } from '../unit/bridge/fakeRtc';
import { FakeMetadata, FakePeer, fakeAudio, fakeNav } from '../unit/bridge/fakes';

const PASSWORD = 'k7m2q9xd4tpew8hn';
const HOST_TURN = [{ urls: ['turn:turn.example:3478?transport=udp'], username: 'h', credential: 'hc' }];
const GUEST_TURN = [{ urls: ['turn:turn.example:3478?transport=udp'], username: 'g', credential: 'gc' }];
const tick = () => new Promise(r => setTimeout(r, 0));
async function until(cond, label, max = 400) {
  for (let i = 0; i < max; i += 1) { if (cond()) return; await tick(); }
  throw new Error(`timed out waiting for ${label}`);
}

function createRelay() {
  const core = createRoomCore({ stored: undefined, sockets: [], now: () => Date.now(), randomId: () => toBase64url(randomBytes(9)) });
  const socks = new Map();
  const log = [];
  let n = 0;
  const deliver = (id, msg) => { const s = socks.get(id); if (s) setTimeout(() => s.serverMessage(JSON.stringify(msg)), 0); };
  const apply = fx => {
    for (const e of fx) {
      if (e.type === 'send') { log.push({ to: socks.get(e.to)?.role, msg: e.msg }); deliver(e.to, e.msg); }
      else if (e.type === 'hello') deliver(e.to, e.role === 'host' ? { t: 'hello', version: 'v1', protocol: 1, iceServers: HOST_TURN } : { t: 'hello', version: 'v1', protocol: 1, guestId: e.guestId });
      else if (e.type === 'turn') deliver(e.to, { t: 'turn', iceServers: GUEST_TURN });
      else if (e.type === 'close') { const s = socks.get(e.to); if (s) setTimeout(() => s.serverClose(e.code, e.reason), 0); }
    }
  };
  class RelaySocket extends EventTarget {
    constructor(url) {
      super();
      this.id = `s${(n += 1)}`;
      this.role = new URL(url).searchParams.get('role');
      this.readyState = 0;
      this.closeCode = null;
      socks.set(this.id, this);
      apply(core.open(this.id, this.role));
      setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.fire('open', new Event('open')); } }, 0);
    }
    fire(type, event) { this[`on${type}`]?.(event); this.dispatchEvent(event); }
    send(text) {
      if (this.readyState !== 1) throw new Error('InvalidStateError');
      const msg = JSON.parse(text);
      log.push({ from: this.role, msg });
      const extra = (msg.t === 'claim' || msg.t === 'reclaim') ? { tokenHash: createHash('sha256').update(msg.hostToken).digest('hex') } : {};
      apply(core.message(this.id, text, extra));
    }
    close(code = 1000) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.closeCode = code;
      apply(core.closed(this.id));
      socks.delete(this.id);
      const ev = new Event('close'); ev.code = code;
      setTimeout(() => this.fire('close', ev), 0);
    }
    serverMessage(data) { if (this.readyState === 1) this.fire('message', new MessageEvent('message', { data })); }
    serverClose(code) {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.closeCode = code;
      apply(core.closed(this.id));
      socks.delete(this.id);
      const ev = new Event('close'); ev.code = code;
      this.fire('close', ev);
    }
  }
  return { RelaySocket, log, core };
}

/** Bridges the guest's and the host's fake channels both ways (async). */
function wireChannels(guestPc, hostPc) {
  for (const label of ['ctl', 'state']) {
    const g = guestPc.channels[label];
    const h = hostPc.channels[label];
    g.send = data => { if (g.readyState !== 'open') throw new Error('InvalidStateError'); g.sent.push(JSON.parse(data)); setTimeout(() => h.receive(data), 0); };
    h.send = text => { h.sent.push(JSON.parse(text)); setTimeout(() => g.receive(text), 0); };
  }
}

const peers = [];
async function setupHost({ control = true } = {}) {
  const relay = createRelay();
  const roomId = newRoomId();
  const executed = [];
  const host = createHostSession({
    roomId, password: PASSWORD, hostToken: newHostToken(), control,
    signalingFactory: ({ hostToken, onHello, onMessage, onStatus }) => createHostSignaling({ url: `ws://x/api/bridge/room/${roomId}?role=host`, hostToken, WebSocketImpl: relay.RelaySocket, onHello, onMessage, onStatus }),
    peerFactory: opts => { const p = createGuestPeer({ ...opts, RTCPeerConnectionImpl: FakePeerConnection }); peers.push(p); return p; },
    executor: {
      tune: async (hz, mode) => { executed.push(['tune', hz, mode]); return { ok: true }; },
      command: async name => { executed.push(['cmd', name]); return { ok: true }; },
      recall: async slot => { executed.push(['recall', slot.slotNumber]); return { ok: true }; },
    },
    radio: { commands: () => ['left', 'right', 'nextBand'], firmware: () => '2.42', bands: [{ name: '31M', minHz: 9_000_000, maxHz: 10_000_000 }], slots: () => [{ slotNumber: 1, band: '31M', frequency: 9_580_000, mode: 'AM', name: 'R1' }] },
    track: { id: 'track' }, stream: { id: 'stream' },
  });
  const started = await host.start();
  expect(started).toEqual({ ok: true });
  return { relay, roomId, host, executed };
}

afterEach(() => { FakePeer.instances = []; FakePeerConnection.instances = []; peers.length = 0; });

describe('the guest against the host as built (through RoomCore)', () => {
  it('joins, gets session/lease/slots/state, tunes, restarts ICE over ctl, and sees Stop', async () => {
    const { relay, roomId, host, executed } = await setupHost();
    const nav = fakeNav();
    const session = createGuestSession({ roomId, deps: { joinDeps: { WebSocketImpl: relay.RelaySocket, PeerConnectionImpl: FakePeer, url: `ws://x/api/bridge/room/${roomId}?role=guest`, iceServers: [], stepMs: 5000, connectMs: 3000 }, win: new EventTarget(), nav, doc: Object.assign(new EventTarget(), { visibilityState: 'visible' }), MediaMetadataImpl: FakeMetadata } });
    session.bindMedia({ audio: fakeAudio(), keepAlive: fakeAudio() });
    session.connect(PASSWORD);
    await until(() => FakePeer.instances.at(-1)?.remoteDescription, 'guest applies cpace3');
    const guestPc = FakePeer.instances.at(-1);
    const hostPc = FakePeerConnection.instances.at(-1);
    // The wire as sent: cpace2 exact keys, MAC verified by the REAL host (admit came)
    const cpace2 = relay.log.find(e => e.from === 'guest' && e.msg.payload?.t === 'cpace2').msg;
    expect(Object.keys(cpace2.payload).sort()).toEqual(['mac', 'sdp', 't', 'yGuest']);
    expect(relay.log.some(e => e.to === 'guest' && e.msg.t === 'admitted')).toBe(true);
    const candidate = n => ({ candidate: `candidate:${n} 1 udp 1 203.0.113.${n} 5000 typ host`, sdpMid: '0', sdpMLineIndex: 0 });
    guestPc.emitCandidate(candidate(7));
    hostPc.localCandidate(candidate(8));
    await until(() => relay.log.some(e => e.from === 'guest' && e.msg.payload?.t === 'cand'), 'guest candidates');
    await until(() => relay.log.some(e => e.to === 'guest' && e.msg.payload?.t === 'cand'), 'host candidates');
    wireChannels(guestPc, hostPc);
    hostPc.connect();
    guestPc.connect();
    await until(() => session.getSnapshot().phase === 'listening', 'listening');
    await until(() => session.getSnapshot().listener.session, 'session message');
    const snap = session.getSnapshot();
    expect(snap.listener.session).toMatchObject({ protocol: 1, device: { label: 'ATS Mini', firmware: '2.42' }, control: true, commands: ['left', 'right', 'nextBand'], bands: ['31M'] });
    expect(snap.listener.slots).toEqual([{ slotNumber: 1, band: '31M', frequency: 9_580_000, mode: 'AM', name: 'R1' }]);
    expect(snap.listener.lease).toEqual({ holder: null, number: null });
    // The guest closed its socket with 1000; the host keeps the peer.
    await until(() => relay.log.some(e => e.to === 'host' && e.msg.t === 'left'), 'left');
    expect(peers[0].state).toBe('connected');
    // A real status frame (label strings) reaches the guest.
    host.statusFrame({ frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, rssi: 40, snr: 12 });
    await until(() => session.getSnapshot().listener.state, 'state');
    expect(session.getSnapshot().listener.state).toMatchObject({ stepIdx: '5k', bandwidthIdx: '4.0k' });
    // Tune: takes the lease, runs on the host, ok result, lease with holderNumber 1.
    const tune = await session.tune(9_420_000, 'AM');
    expect(tune).toEqual({ ok: true, reason: null });
    expect(executed).toEqual([['tune', 9_420_000, 'AM']]);
    await until(() => session.getSnapshot().listener.lease.holder !== null, 'lease');
    expect(session.getSnapshot().listener.lease.number).toBe(1);
    // The lease holder is this guest's own id (leaseOf → 'mine').
    expect(session.getSnapshot().listener.lease.holder).toBe(session.getSnapshot().guestId);
    expect(leaseOf(session.getSnapshot().listener, session.getSnapshot().guestId)).toBe('mine');
    // Candidates crossed the relay as { candidate, sdpMid, sdpMLineIndex }.
    const cands = relay.log.filter(e => e.msg.payload?.t === 'cand').flatMap(e => e.msg.payload.candidates);
    expect(cands.length).toBeGreaterThan(0);
    for (const c of cands) expect(Object.keys(c).sort()).toEqual(['candidate', 'sdpMLineIndex', 'sdpMid']);
    expect(relay.log.some(e => e.from === 'guest' && e.msg.payload?.t === 'cand')).toBe(true);
    expect(relay.log.some(e => e.to === 'guest' && e.msg.payload?.t === 'cand')).toBe(true);
    // Out of band → 'range'; a command the radio lacks → 'command'.
    expect(await session.tune(20_000_000)).toEqual({ ok: false, reason: 'range' });
    expect(session.getSnapshot().refusal).toMatchObject({ group: 'tune', key: 'outOfRange' });
    expect(await session.command('agcUp')).toEqual({ ok: false, reason: 'command' });
    expect(await session.recall({ slotNumber: 1, name: 'R1', frequency: 9_580_000, mode: 'AM' })).toEqual({ ok: true, reason: null });
    // TURN renewal: the host asks, the guest re-offers over ctl, the host answers.
    const firstAnswer = guestPc.remoteDescription.sdp;
    expect(peers[0].requestRestart()).toBe(true);
    await until(() => guestPc.offers === 2, 'guest restart offer');
    await tick();
    guestPc.setGathering('complete');
    await until(() => hostPc.localDescription && hostPc.remoteDescription?.sdp?.includes('restart'), 'host applies ctl reoffer');
    hostPc.finishGathering();
    await until(() => guestPc.remoteDescription?.sdp !== firstAnswer, 'guest applies ctl reanswer');
    expect(session.getSnapshot().phase).toBe('listening');
    // Stop: the guest sees "stopped".
    await host.stop();
    await until(() => session.getSnapshot().phase === 'stopped', 'stopped');
    session.dispose();
  });

  it('falls back to its own TURN with a room re-offer the real host answers', async () => {
    const { relay, roomId, host } = await setupHost();
    const join = joinRoom({ roomId, password: PASSWORD, deps: { WebSocketImpl: relay.RelaySocket, PeerConnectionImpl: FakePeer, url: `ws://x/api/bridge/room/${roomId}?role=guest`, iceServers: [], stepMs: 5000, connectMs: 3000, now: () => 1000 } });
    join.catch(() => {});
    await until(() => FakePeer.instances.at(-1)?.remoteDescription, 'cpace3 applied');
    const guestPc = FakePeer.instances.at(-1);
    const hostPc = FakePeerConnection.instances.at(-1);
    const firstAnswer = guestPc.remoteDescription.sdp;
    guestPc.setState('failed');
    await until(() => relay.log.some(e => e.to === 'guest' && e.msg.t === 'from-host' && e.msg.payload.t === 'reanswer'), 'room reanswer');
    expect(relay.log.filter(e => e.from === 'guest').map(e => e.msg.t === 'to-host' ? e.msg.payload.t : e.msg.t)).toContain('turn');
    await until(() => guestPc.remoteDescription?.sdp !== firstAnswer, 'guest applies room reanswer');
    expect(hostPc.remoteDescription.sdp).toContain('restart');
    wireChannels(guestPc, hostPc);
    hostPc.connect();
    guestPc.connect();
    const link = await join;
    expect(link.ownTurn).toEqual({ expiresAt: 1000 + 2 * 60 * 60 * 1000 });
    expect(guestPc.config.iceServers).toEqual(GUEST_TURN);
    link.pc.close();
    await host.stop();
  });

  it('a wrong password is refused by the real host as `password`', async () => {
    const { relay, roomId, host } = await setupHost();
    let error = null;
    try {
      await joinRoom({ roomId, password: 'not-the-password-123', deps: { WebSocketImpl: relay.RelaySocket, PeerConnectionImpl: FakePeer, url: `ws://x/api/bridge/room/${roomId}?role=guest`, iceServers: [], stepMs: 5000, connectMs: 3000 } });
    } catch (e) { error = e; }
    expect(error).toBeInstanceOf(JoinError);
    expect(error.kind).toBe('password');
    await host.stop();
  });

  it('control off, kick', async () => {
    const { relay, roomId, host } = await setupHost();
    const session = createGuestSession({ roomId, deps: { joinDeps: { WebSocketImpl: relay.RelaySocket, PeerConnectionImpl: FakePeer, url: `ws://x/api/bridge/room/${roomId}?role=guest`, iceServers: [], stepMs: 5000, connectMs: 3000 }, win: new EventTarget(), nav: fakeNav(), doc: Object.assign(new EventTarget(), { visibilityState: 'visible' }), MediaMetadataImpl: FakeMetadata } });
    session.bindMedia({ audio: fakeAudio(), keepAlive: fakeAudio() });
    session.connect(PASSWORD);
    await until(() => FakePeer.instances.at(-1)?.remoteDescription, 'cpace3');
    wireChannels(FakePeer.instances.at(-1), FakePeerConnection.instances.at(-1));
    FakePeerConnection.instances.at(-1).connect();
    FakePeer.instances.at(-1).connect();
    await until(() => session.getSnapshot().listener.session, 'session');
    host.setControl(false);
    await until(() => session.getSnapshot().listener.session.control === false, 'control off');
    expect(session.getSnapshot().listener.slots).toEqual([]);
    expect(await session.tune(9_420_000)).toEqual({ ok: false, reason: 'control' });
    host.kick(session.getSnapshot().guestId);
    await until(() => session.getSnapshot().phase === 'kicked', 'kicked');
    await host.stop();
  });

  it('Disconnect while holding the lease makes the host free it (lease holder null)', async () => {
    const { relay, roomId, host, executed } = await setupHost();
    const session = createGuestSession({ roomId, deps: { joinDeps: { WebSocketImpl: relay.RelaySocket, PeerConnectionImpl: FakePeer, url: `ws://x/api/bridge/room/${roomId}?role=guest`, iceServers: [], stepMs: 5000, connectMs: 3000 }, win: new EventTarget(), nav: fakeNav(), doc: Object.assign(new EventTarget(), { visibilityState: 'visible' }), MediaMetadataImpl: FakeMetadata } });
    session.bindMedia({ audio: fakeAudio(), keepAlive: fakeAudio() });
    session.connect(PASSWORD);
    await until(() => FakePeer.instances.at(-1)?.remoteDescription, 'cpace3');
    const hostPc = FakePeerConnection.instances.at(-1);
    wireChannels(FakePeer.instances.at(-1), hostPc);
    hostPc.connect();
    FakePeer.instances.at(-1).connect();
    await until(() => session.getSnapshot().listener.session, 'session');
    expect(await session.tune(9_420_000, 'AM')).toEqual({ ok: true, reason: null });
    expect(executed.length).toBe(1);
    await until(() => session.getSnapshot().listener.lease.holder === session.getSnapshot().guestId, 'lease held');
    session.disconnect();
    const leases = () => hostPc.channels.ctl.sent.filter(m => m.t === 'lease');
    await until(() => leases().at(-1)?.holder === null, 'lease freed');
    await host.stop();
  });
});
