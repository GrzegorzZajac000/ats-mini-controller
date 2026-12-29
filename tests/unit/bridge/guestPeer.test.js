// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGuestHandshake } from '@/bridge/handshake';
import { CONNECT_TIMEOUT_MS, createGuestPeer, KICK_FLUSH_MS } from '@/bridge/host/guestPeer';
import { HANDSHAKE_TIMEOUT_MS, MAX_INVALID_MESSAGES } from '@/bridge/protocol';
import { RESTART_GATHER_MS } from '@/bridge/rtc';
import { FakePeerConnection, OFFER_SDP, hostCandidate } from './fakeRtc';

const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
const PW = 'k7m2q9xd4tpew8hn';
const SERVERS = [{ urls: 'turn:turn.cloudflare.com:3478', username: 'u', credential: 'c' }];
let signals;
let events;
let peer;
let guest;

function make(password = PW) {
  signals = [];
  events = { verdicts: [], open: 0, intents: [], closed: [] };
  FakePeerConnection.instances = [];
  peer = createGuestPeer({
    guestId: 'guest001', password: PW, roomId: ROOM, iceServers: SERVERS, track: { id: 'clone' }, stream: { id: 's' },
    sendSignal: p => signals.push(p),
    onVerdict: v => events.verdicts.push(v), onOpen: () => { events.open += 1; },
    onIntent: m => events.intents.push(m), onClosed: r => events.closed.push(r),
    RTCPeerConnectionImpl: FakePeerConnection,
  });
  guest = createGuestHandshake({ password, roomId: ROOM });
  peer.start();
  expect(guest.acceptCpace1(signals[0])).toEqual({ ok: true });
}
async function admitted(offer = OFFER_SDP) {
  make();
  await peer.handleSignal(guest.cpace2(offer));
  return FakePeerConnection.instances[0];
}

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); });
afterEach(() => vi.useRealTimers());

describe('guest peer: joining', () => {
  it('admits the right password and answers with a MAC the guest can check', async () => {
    const pc = await admitted();
    expect(events.verdicts).toEqual([{ ok: true }]);
    expect(pc.config).toMatchObject({ iceServers: SERVERS, iceTransportPolicy: 'all' });
    expect(pc.channels.ctl.options).toEqual({ id: 1, negotiated: true, ordered: true });
    expect(pc.channels.state.options).toEqual({ id: 0, negotiated: true, ordered: false, maxRetransmits: 0 });
    expect(pc.remoteDescription.sdp).toContain('usedtx=0;useinbandfec=1;maxaveragebitrate=32000');
    expect(pc.sender.track).toEqual({ id: 'clone' });
    const cpace3 = signals.find(s => s.t === 'cpace3');
    expect(guest.acceptCpace3(cpace3)).toEqual({ ok: true, sdp: pc.localDescription.sdp });
    expect(peer.state).toBe('connecting');
  });

  it('rejects a wrong password without opening a connection', async () => {
    make('k7m2q9xd4tpew8hX');
    await peer.handleSignal(guest.cpace2(OFFER_SDP));
    expect(events.verdicts).toEqual([{ ok: false, reason: 'password' }]);
    expect(events.closed).toEqual(['rejected']);
    expect(FakePeerConnection.instances).toHaveLength(0);
  });

  it('drops a join that sends no offer within 20 s', () => {
    make();
    vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS);
    expect(events.closed).toEqual(['timeout']);
  });

  it('applies early candidates after the offer and batches its own through the room until connected', async () => {
    make();
    peer.handleSignal({ t: 'cand', candidates: [hostCandidate(9)] });
    await peer.handleSignal(guest.cpace2(OFFER_SDP));
    const pc = FakePeerConnection.instances[0];
    expect(pc.candidates).toEqual([hostCandidate(9)]);
    expect(signals.map(s => s.t)).toEqual(['cpace1', 'cpace3']);
    pc.localCandidate(hostCandidate(1));
    vi.advanceTimersByTime(100);
    expect(signals.at(-1)).toEqual({ t: 'cand', candidates: [hostCandidate(1)] });
    pc.connect();
    const before = signals.length;
    pc.localCandidate(hostCandidate(2));
    vi.advanceTimersByTime(100);
    peer.handleSignal({ t: 'cand', candidates: [hostCandidate(3)] });
    expect(signals).toHaveLength(before);
    expect(pc.candidates).toHaveLength(1);
  });

  it('holds candidates gathered before cpace3 and sends them after it', async () => {
    make();
    const pending = peer.handleSignal(guest.cpace2(OFFER_SDP));
    // A full batch would go out at once if it were not held.
    for (let i = 1; i <= 8; i += 1) FakePeerConnection.instances[0].localCandidate(hostCandidate(i));
    await pending;
    expect(signals.map(s => s.t)).toEqual(['cpace1', 'cpace3', 'cand']);
    expect(signals.at(-1).candidates).toHaveLength(8);
  });

  it('keeps a join whose ICE failed open for the guest’s own-TURN re-offer through the room', async () => {
    const pc = await admitted();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS - 1000);
    pc.fail();
    expect(events.closed).toEqual([]);
    expect(peer.state).toBe('connecting');
    await peer.handleSignal(guest.reoffer(`${OFFER_SDP}a=ice-ufrag:turn\r\n`));
    expect(pc.remoteDescription.sdp).toContain('a=ice-ufrag:turn');
    expect(guest.acceptReanswer(signals.at(-1))).toEqual({ ok: true, sdp: pc.localDescription.sdp });
    // The re-offer opened a new connect window: the first one would have run out here.
    vi.advanceTimersByTime(1000);
    expect(events.closed).toEqual([]);
    // The guest connects and closes its socket at once; the room's `left` may come first.
    peer.signalClosed();
    expect(events.closed).toEqual([]);
    pc.connect();
    expect(events.open).toBe(1);
    expect(peer.state).toBe('connected');
  });

  it('ends a failed join once no re-offer can come: its signaling socket closed, in either order', async () => {
    let pc = await admitted();
    pc.fail();
    peer.signalClosed();
    expect(events.closed).toEqual(['failed']);
    pc = await admitted();
    peer.signalClosed();
    expect(events.closed).toEqual([]);
    pc.fail();
    expect(events.closed).toEqual(['failed']);
    expect(pc.closed).toBe(true);
  });

  it('a closed signaling socket ends a join only before the offer', async () => {
    const pc = await admitted();
    peer.signalClosed();
    expect(events.closed).toEqual([]);
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS);
    expect(events.closed).toEqual(['timeout']);
    expect(pc.closed).toBe(true);
    make();
    peer.signalClosed();
    expect(events.closed).toEqual(['left']);
  });
});

describe('guest peer: connected', () => {
  it('opens once, then passes validated intents on', async () => {
    const pc = await admitted();
    pc.connect();
    expect(events.open).toBe(1);
    expect(peer.state).toBe('connected');
    pc.channels.ctl.receive({ t: 'tune', id: 1, hz: 9_580_000 });
    pc.channels.ctl.receive({ t: 'release' });
    expect(events.intents).toEqual([{ t: 'tune', id: 1, hz: 9_580_000 }, { t: 'release' }]);
    expect(peer.sendState({ t: 'state', seq: 1 })).toBe(true);
    expect(pc.channels.state.sent).toEqual([{ t: 'state', seq: 1 }]);
  });

  it('disconnects a guest after 20 invalid messages', async () => {
    const pc = await admitted();
    pc.connect();
    for (let i = 0; i < MAX_INVALID_MESSAGES - 1; i += 1) pc.channels.ctl.receive('{"t":"setVolume"}');
    expect(events.closed).toEqual([]);
    peer.invalid();
    expect(events.closed).toEqual(['invalid']);
    expect(pc.closed).toBe(true);
  });

  it('restarts ICE over ctl: notice, guest reoffer, MAC-checked reanswer after gathering', async () => {
    const pc = await admitted();
    pc.connect();
    expect(peer.requestRestart()).toBe(true);
    expect(pc.channels.ctl.sent.at(-1)).toEqual({ t: 'notice', kind: 'iceRestart' });
    peer.setIceServers([{ urls: 'turn:new' }]);
    expect(pc.config.iceServers).toEqual([{ urls: 'turn:new' }]);
    pc.iceGatheringState = 'complete';
    const signalsBefore = signals.length;
    const ctlBefore = pc.channels.ctl.sent.length;
    pc.channels.ctl.receive(guest.reoffer(`${OFFER_SDP}a=ice-ufrag:x\r\n`));
    // 'complete' is still reported right after the restart: the reanswer waits for the new gathering.
    await vi.advanceTimersByTimeAsync(0);
    expect(pc.iceGatheringState).toBe('gathering');
    expect(pc.channels.ctl.sent).toHaveLength(ctlBefore);
    pc.localCandidate(hostCandidate(5));
    pc.finishGathering();
    await vi.waitFor(() => expect(pc.channels.ctl.sent.at(-1).t).toBe('reanswer'));
    expect(guest.acceptReanswer(pc.channels.ctl.sent.at(-1)).ok).toBe(true);
    expect(signals).toHaveLength(signalsBefore);
  });

  it('kick tells the guest, then closes', async () => {
    const pc = await admitted();
    pc.connect();
    peer.kick();
    expect(pc.channels.ctl.sent.at(-1)).toEqual({ t: 'notice', kind: 'kicked' });
    expect(events.closed).toEqual([]);
    vi.advanceTimersByTime(KICK_FLUSH_MS);
    expect(events.closed).toEqual(['kicked']);
  });

  it('a failed connection or a closed ctl channel ends the peer once', async () => {
    const pc = await admitted();
    pc.connect();
    pc.fail();
    pc.channels.ctl.close();
    expect(events.closed).toEqual(['failed']);
  });

  it('replaces the audio track without renegotiating', async () => {
    const pc = await admitted();
    pc.connect();
    const answersBefore = FakePeerConnection.answers;
    const localBefore = pc.localDescription;
    const remoteBefore = pc.remoteDescription;
    const signalsBefore = signals.length;
    const ctlBefore = pc.channels.ctl.sent.length;
    expect(await peer.replaceTrack({ id: 'new' })).toBe(true);
    expect(pc.sender.track).toEqual({ id: 'new' });
    expect(FakePeerConnection.answers).toBe(answersBefore);
    expect(pc.localDescription).toBe(localBefore);
    expect(pc.remoteDescription).toBe(remoteBefore);
    expect(signals).toHaveLength(signalsBefore);
    expect(pc.channels.ctl.sent).toHaveLength(ctlBefore);
    expect(FakePeerConnection.instances).toHaveLength(1);
  });
});

describe('guest peer: hostile input', () => {
  it('uses the handshake up on a malformed cpace2: no retry with a valid one', async () => {
    make();
    await peer.handleSignal({ t: 'cpace2', y: 1, sdp: {} });
    expect(events.verdicts).toHaveLength(1);
    expect(events.verdicts[0].ok).toBe(false);
    expect(events.closed).toEqual(['rejected']);
    await peer.handleSignal(guest.cpace2(OFFER_SDP));
    expect(events.verdicts).toHaveLength(1);
    expect(FakePeerConnection.instances).toHaveLength(0);
  });

  it('uses a fresh handshake per join: a cpace2 built for another join never admits', async () => {
    make();
    const stale = guest.cpace2(OFFER_SDP);
    make();
    await peer.handleSignal(stale);
    expect(events.verdicts).toEqual([{ ok: false, reason: 'password' }]);
    expect(FakePeerConnection.instances).toHaveLength(0);
  });

  it('never indexes by a message-supplied type and never throws', async () => {
    await admitted();
    for (const t of ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 7, null]) {
      expect(() => peer.handleSignal({ t })).not.toThrow();
    }
    expect(() => peer.handleSignal(null)).not.toThrow();
    expect(() => peer.handleSignal('x')).not.toThrow();
    const pc = FakePeerConnection.instances[0];
    pc.connect();
    for (const raw of ['{"t":"__proto__"}', '{"t":"constructor"}', 'not json', '[]', 'null']) {
      expect(() => pc.channels.ctl.receive(raw)).not.toThrow();
    }
    expect(events.intents).toEqual([]);
    expect(events.closed).toEqual([]);
  });

  it('a throwing RTCPeerConnection is a failed join, not a crash', async () => {
    make();
    const broken = createGuestPeer({
      guestId: 'g', password: PW, roomId: ROOM, iceServers: SERVERS, track: {}, stream: {},
      sendSignal: p => signals.push(p), onClosed: r => events.closed.push(r),
      RTCPeerConnectionImpl: class { constructor() { throw new Error('boom'); } },
    });
    broken.start();
    const g = createGuestHandshake({ password: PW, roomId: ROOM });
    g.acceptCpace1(signals.at(-1));
    await expect(broken.handleSignal(g.cpace2(OFFER_SDP))).resolves.toBeUndefined();
    expect(events.closed).toEqual(['failed']);
  });

  it('a malformed or forged reoffer counts as invalid', async () => {
    const pc = await admitted();
    pc.connect();
    for (let i = 0; i < MAX_INVALID_MESSAGES; i += 1) pc.channels.ctl.receive({ t: 'reoffer', sdp: 'x', mac: 'AAAA' });
    expect(events.closed).toEqual(['invalid']);
  });
});

describe('guest peer: room reoffers and cleanup', () => {
  const reofferAfter = n => guest.reoffer(`${OFFER_SDP}a=ice-ufrag:r${n}\r\n`);

  it('refuses a room reoffer once connected: nothing renegotiates', async () => {
    const pc = await admitted();
    pc.connect();
    const answers = FakePeerConnection.answers;
    const remote = pc.remoteDescription;
    const before = signals.length;
    await peer.handleSignal(reofferAfter(1));
    expect(pc.remoteDescription).toBe(remote);
    expect(FakePeerConnection.answers).toBe(answers);
    expect(signals).toHaveLength(before);
  });

  it('answers two room reoffers while connecting, the third is invalid and re-arms nothing', async () => {
    const pc = await admitted();
    pc.fail();
    const reanswers = () => signals.filter(x => x.t === 'reanswer').length;
    await peer.handleSignal(reofferAfter(1));
    expect(reanswers()).toBe(1);
    pc.fail();
    await peer.handleSignal(reofferAfter(2));
    expect(reanswers()).toBe(2);
    pc.fail();
    const answers = FakePeerConnection.answers;
    const remote = pc.remoteDescription;
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS - 1000);
    await peer.handleSignal(reofferAfter(3));
    expect(FakePeerConnection.answers).toBe(answers);
    expect(pc.remoteDescription).toBe(remote);
    vi.advanceTimersByTime(1000);
    expect(events.closed).toEqual(['timeout']);
  });

  it('a room reoffer in flight refuses a second one sent back to back', async () => {
    const pc = await admitted();
    pc.fail();
    const first = peer.handleSignal(reofferAfter(1));
    const second = peer.handleSignal(reofferAfter(2));
    await Promise.all([first, second]);
    expect(signals.filter(x => x.t === 'reanswer')).toHaveLength(1);
    expect(pc.remoteDescription.sdp).toContain('a=ice-ufrag:r1');
  });

  it('a ctl reoffer with a forged MAC is invalid even when a restart was requested', async () => {
    const pc = await admitted();
    pc.connect();
    expect(peer.requestRestart()).toBe(true);
    pc.flipOnSld = false;
    const answers = FakePeerConnection.answers;
    const remote = pc.remoteDescription;
    const ctlBefore = pc.channels.ctl.sent.length;
    pc.channels.ctl.receive({ ...reofferAfter(1), mac: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
    await vi.advanceTimersByTimeAsync(RESTART_GATHER_MS);
    expect(FakePeerConnection.answers).toBe(answers);
    expect(pc.remoteDescription).toBe(remote);
    expect(pc.channels.ctl.sent.slice(ctlBefore).filter(m => m.t === 'reanswer')).toEqual([]);
    for (let i = 1; i < MAX_INVALID_MESSAGES; i += 1) pc.channels.ctl.receive({ ...reofferAfter(1), mac: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' });
    expect(events.closed).toEqual(['invalid']);
  });

  it('a room reoffer with a forged MAC is invalid', async () => {
    const pc = await admitted();
    pc.fail();
    const remote = pc.remoteDescription;
    const forged = { ...reofferAfter(1), mac: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
    await peer.handleSignal(forged);
    expect(pc.remoteDescription).toBe(remote);
    expect(signals.map(s => s.t)).toEqual(['cpace1', 'cpace3']);
  });

  it('drops pending candidates on close instead of flushing them', async () => {
    const pc = await admitted();
    const before = signals.length;
    pc.localCandidate(hostCandidate(1));
    peer.close('stopped');
    vi.advanceTimersByTime(1000);
    expect(signals).toHaveLength(before);
  });

  it('a second kick schedules nothing and a close clears the kick timer', async () => {
    const pc = await admitted();
    pc.connect();
    peer.kick();
    peer.kick();
    expect(pc.channels.ctl.sent.filter(m => m.kind === 'kicked')).toHaveLength(1);
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    peer.close('left');
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(KICK_FLUSH_MS * 2);
    expect(events.closed).toEqual(['left']);
  });

  it('a kick while connecting ends the join at once: a connect inside the flush window admits nobody', async () => {
    const pc = await admitted();
    peer.kick();
    expect(events.closed).toEqual(['kicked']);
    pc.connect();
    vi.advanceTimersByTime(KICK_FLUSH_MS);
    expect(events.open).toBe(0);
    expect(events.closed).toEqual(['kicked']);
    expect(pc.closed).toBe(true);
  });

  it('answers a room reoffer while the host’s own ICE is still checking (the two agents fail independently)', async () => {
    const pc = await admitted();
    vi.advanceTimersByTime(CONNECT_TIMEOUT_MS - 1000);
    await peer.handleSignal(reofferAfter(1));
    expect(pc.remoteDescription.sdp).toContain('a=ice-ufrag:r1');
    expect(guest.acceptReanswer(signals.at(-1))).toEqual({ ok: true, sdp: pc.localDescription.sdp });
    // A fresh connect window: the first one would have run out here.
    vi.advanceTimersByTime(1000);
    expect(events.closed).toEqual([]);
    pc.connect();
    expect(peer.state).toBe('connected');
  });

  it('a relabelled cpace2 is no reoffer, even once its ufrag is no longer the one in use', async () => {
    const c2Sdp = `${OFFER_SDP}a=ice-ufrag:u0\r\n`;
    const pc = await admitted(c2Sdp);
    const c2 = guest.cpace2(c2Sdp);
    await peer.handleSignal(reofferAfter(1));
    expect(pc.remoteDescription.sdp).toContain('a=ice-ufrag:r1');
    const answers = FakePeerConnection.answers;
    // u0 differs from r1: only the MAC's message type tells the two apart.
    await peer.handleSignal({ t: 'reoffer', sdp: c2.sdp, mac: c2.mac });
    expect(FakePeerConnection.answers).toBe(answers);
    expect(pc.remoteDescription.sdp).toContain('a=ice-ufrag:r1');
    expect(signals.filter(x => x.t === 'reanswer')).toHaveLength(1);
    // It used up none of the guest's two: its second re-offer is still answered.
    await peer.handleSignal(reofferAfter(2));
    expect(signals.filter(x => x.t === 'reanswer')).toHaveLength(2);
  });

  it('a replayed reoffer (the ufrag already in use) is invalid, through the room and over ctl', async () => {
    const pc = await admitted();
    const first = reofferAfter(1);
    await peer.handleSignal(first);
    const answers = FakePeerConnection.answers;
    await peer.handleSignal(first);
    expect(FakePeerConnection.answers).toBe(answers);
    expect(signals.filter(x => x.t === 'reanswer')).toHaveLength(1);
    pc.connect();
    expect(peer.requestRestart()).toBe(true);
    pc.flipOnSld = false;
    pc.iceGatheringState = 'complete';
    // The ufrag in use, or none at all: refused, and the host's request stays open.
    pc.channels.ctl.receive(first);
    pc.channels.ctl.receive(guest.reoffer(OFFER_SDP));
    await vi.advanceTimersByTimeAsync(RESTART_GATHER_MS);
    expect(FakePeerConnection.answers).toBe(answers);
    pc.channels.ctl.receive(reofferAfter(2));
    await vi.advanceTimersByTimeAsync(RESTART_GATHER_MS);
    expect(FakePeerConnection.answers).toBe(answers + 1);
    expect(guest.acceptReanswer(pc.channels.ctl.sent.at(-1)).ok).toBe(true);
  });

  it('a forged room reoffer uses up none of the guest’s two', async () => {
    const pc = await admitted();
    const forged = n => ({ ...reofferAfter(n), mac: 'A'.repeat(43) });
    await peer.handleSignal(forged(1));
    await peer.handleSignal(forged(2));
    await peer.handleSignal(reofferAfter(3));
    await peer.handleSignal(reofferAfter(4));
    expect(signals.filter(x => x.t === 'reanswer')).toHaveLength(2);
    expect(pc.remoteDescription.sdp).toContain('a=ice-ufrag:r4');
  });

  it('after a fallback reanswer through the room, trickles the restart’s candidates through the room until connected', async () => {
    const pc = await admitted();
    pc.fail();
    await peer.handleSignal(reofferAfter(1));
    expect(signals.at(-1).t).toBe('reanswer');
    const at = signals.length;
    pc.localCandidate(hostCandidate(7));
    pc.localCandidate(hostCandidate(8));
    vi.advanceTimersByTime(100);
    expect(signals.slice(at)).toEqual([{ t: 'cand', candidates: [hostCandidate(7), hostCandidate(8)] }]);
    pc.connect();
    pc.localCandidate(hostCandidate(9));
    vi.advanceTimersByTime(100);
    expect(signals).toHaveLength(at + 1);
  });

  it('a track replaced while the guest is still in its handshake is the one its connection sends', async () => {
    make();
    expect(await peer.replaceTrack({ id: 'next' })).toBe(true);
    await peer.handleSignal(guest.cpace2(OFFER_SDP));
    expect(FakePeerConnection.instances[0].sender.track).toEqual({ id: 'next' });
  });

  it('throwing session callbacks never break the peer', async () => {
    make();
    const closed = [];
    const throwing = (extra = {}) => {
      const p = createGuestPeer({
        guestId: 'g', password: PW, roomId: ROOM, iceServers: SERVERS, track: {}, stream: {},
        sendSignal: x => signals.push(x), onVerdict: () => { throw new Error('verdict'); },
        onClosed: r => { closed.push(r); throw new Error('closed'); }, RTCPeerConnectionImpl: FakePeerConnection, ...extra,
      });
      p.start();
      return p;
    };
    // A refused join still ends as rejected.
    const refused = throwing();
    const wrong = createGuestHandshake({ password: 'k7m2q9xd4tpew8hX', roomId: ROOM });
    wrong.acceptCpace1(signals.at(-1));
    await expect(refused.handleSignal(wrong.cpace2(OFFER_SDP))).resolves.toBeUndefined();
    expect(closed).toEqual(['rejected']);
    expect(refused.state).toBe('closed');
    // An admitted join whose verdict callback threw (the room may never have heard `admit`) ends as failed, with no connection.
    const admittedPeer = throwing();
    const right = createGuestHandshake({ password: PW, roomId: ROOM });
    right.acceptCpace1(signals.at(-1));
    await expect(admittedPeer.handleSignal(right.cpace2(OFFER_SDP))).resolves.toBeUndefined();
    expect(closed).toEqual(['rejected', 'failed']);
    expect(FakePeerConnection.instances).toHaveLength(0);
    // A close from a timer: the callback's throw stays inside.
    throwing();
    expect(() => vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS)).not.toThrow();
    expect(closed).toEqual(['rejected', 'failed', 'timeout']);
  });

  it('a throwing session callback is reported through reportError', async () => {
    make();
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    try {
      const boom = new Error('closed');
      const p = createGuestPeer({
        guestId: 'g', password: PW, roomId: ROOM, iceServers: SERVERS, track: {}, stream: {},
        sendSignal: x => signals.push(x), onClosed: () => { throw boom; }, RTCPeerConnectionImpl: FakePeerConnection,
      });
      p.start();
      vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS);
      expect(reported).toHaveBeenCalledWith(boom);
    } finally { vi.unstubAllGlobals(); }
  });

  it('answers a ctl reoffer only after the host asked for a restart, once per request', async () => {
    const pc = await admitted();
    pc.connect();
    pc.iceGatheringState = 'new';
    pc.flipOnSld = false;
    const answers = FakePeerConnection.answers;
    pc.channels.ctl.receive(reofferAfter(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(FakePeerConnection.answers).toBe(answers);
    expect(peer.requestRestart()).toBe(true);
    pc.iceGatheringState = 'complete';
    pc.channels.ctl.receive(reofferAfter(2));
    await vi.advanceTimersByTimeAsync(RESTART_GATHER_MS);
    expect(FakePeerConnection.answers).toBe(answers + 1);
    pc.channels.ctl.receive(reofferAfter(3));
    await vi.advanceTimersByTimeAsync(RESTART_GATHER_MS);
    expect(FakePeerConnection.answers).toBe(answers + 1);
  });

  it('a verdict callback that closes synchronously creates no connection', async () => {
    make();
    const closing = createGuestPeer({
      guestId: 'g', password: PW, roomId: ROOM, iceServers: SERVERS, track: {}, stream: {},
      sendSignal: p => signals.push(p), onVerdict: () => closing.close('stopped'), onClosed: r => events.closed.push(r),
      RTCPeerConnectionImpl: FakePeerConnection,
    });
    closing.start();
    const g = createGuestHandshake({ password: PW, roomId: ROOM });
    g.acceptCpace1(signals.at(-1));
    await closing.handleSignal(g.cpace2(OFFER_SDP));
    expect(events.closed).toEqual(['stopped']);
    expect(FakePeerConnection.instances).toHaveLength(0);
  });
});
