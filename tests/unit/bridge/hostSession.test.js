// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GUEST_COMMANDS } from '@/bridge/commands';
import { createHostSession, PATH_POLL_MS, TURN_RENEW_BEFORE_MS, SIGNALING_LOST_NOTICE_MS, STOP_FLUSH_MS, TURN_RETRY_MS } from '@/bridge/host/hostSession';
import { MAX_GUESTS, TURN_TTL_HOST } from '@/bridge/protocol';

const ROOM = 'Usxh8pRpCcE4iSik0cXOTw';
const PW = 'k7m2q9xd4tpew8hn';
const SERVERS = [{ urls: 'turn:t', username: 'u', credential: 'c' }];
const FRAME = { frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 47, rssi: 42, snr: 18 };
const gid = n => `guest${String(n).padStart(3, '0')}`;

let sig;
let peers;
let events;
let snaps;
let executor;
let slots;
let guestSlots; // the host controller's radio.guestSlots, when a test gives one
let clock;
let session;
let hello; // what the room's first hello carries
const TTL_MS = TURN_TTL_HOST * 1000;

function fakeSignaling(opts) {
  sig = {
    opts, sent: [], online: true,
    start: vi.fn(async () => { opts.onStatus({ status: 'online' }); opts.onHello({ version: 'v1', ...hello, first: true, versionChanged: false }); return { ok: true }; }),
    send(msg) { if (!this.online) return false; this.sent.push(msg); return true; },
    close: vi.fn(),
  };
  return sig;
}
function fakePeer(opts) {
  const peer = {
    opts, guestId: opts.guestId, ctl: [], states: [], invalidCount: 0, closed: null, pathValue: { path: 'direct', rttMs: 30 }, restarts: 0, servers: null,
    start: vi.fn(), handleSignal: vi.fn(), signalClosed: vi.fn(),
    invalid() { this.invalidCount += 1; },
    sendCtl(m) { this.ctl.push(m); return true; },
    sendState(m) { this.states.push(m); return true; },
    setIceServers(s) { this.servers = s; },
    requestRestart() { this.restarts += 1; return true; },
    replaceTrack: vi.fn(async () => true),
    path: async () => peer.pathValue,
    kick() { this.close('kicked'); },
    close(reason) { if (this.closed) return; this.closed = reason; opts.onClosed(reason); },
  };
  // Like the real peer: a failed verdict ends the join.
  const verdictOf = opts.onVerdict;
  opts.onVerdict = verdict => { verdictOf(verdict); if (!verdict.ok) peer.close('rejected'); };
  peers.push(peer);
  return peer;
}
// The room (RoomCore) forwards a join only while no other guest is in its
// handshake (joined, neither admitted nor rejected); a second one gets `busy`
// from the room and never reaches the host. The fake room says so.
const inHandshake = p => !p.closed && !sig.sent.some(m => (m.t === 'admit' || m.t === 'reject') && m.guestId === p.guestId);
const join = (n, protocol = 1) => {
  if (peers.some(inHandshake)) throw new Error('the room would answer this join with busy: a handshake is pending');
  sig.opts.onMessage({ t: 'join', guestId: gid(n), protocol });
};
const peerOf = n => peers.find(p => p.guestId === gid(n));
async function connectGuest(n) {
  join(n);
  const p = peerOf(n);
  p.opts.onVerdict({ ok: true });
  p.opts.onOpen();
  return p;
}
const ofType = (list, t) => list.filter(m => m.t === t);

// A fresh session (the previous one, if any, is simply dropped). Its
// monotonic clock follows the fake timers, plus `clock` for the tests that
// move it by hand.
async function startSession() {
  peers = [];
  events = [];
  snaps = [];
  const t0 = Date.now();
  session = createHostSession({
    roomId: ROOM, password: PW, hostToken: 'T'.repeat(43), track: { id: 'clone' }, stream: { id: 's' },
    signalingFactory: fakeSignaling, peerFactory: fakePeer, executor,
    radio: { commands: () => [...GUEST_COMMANDS], firmware: () => '2.42', bands: [{ name: 'ALL', minHz: 150_000, maxHz: 30_000_000 }], slots: () => slots, ...(guestSlots ? { guestSlots } : {}) },
    now: () => clock + (Date.now() - t0), wallClock: () => 1_700_000_000_000 + clock,
    onChange: s => snaps.push(s), onEvent: e => events.push(e),
  });
  expect(await session.start()).toEqual({ ok: true });
}

beforeEach(async () => {
  vi.useFakeTimers();
  clock = 0;
  hello = { iceServers: SERVERS, turnError: null };
  slots = [{ slotNumber: 3, band: '31M', frequency: 9_580_000, mode: 'AM', name: 'R Australia' }];
  guestSlots = null;
  executor = { tune: vi.fn(async () => ({ ok: true })), command: vi.fn(async () => ({ ok: true })), recall: vi.fn(async () => ({ ok: true })) };
  await startSession();
});
const refreshes = () => sig.sent.filter(m => m.t === 'turn-refresh').length;
// Up to the first renewal of the hello's credentials: a turn-refresh is now outstanding.
const untilRenewal = () => { vi.advanceTimersByTime(TTL_MS - TURN_RENEW_BEFORE_MS); expect(refreshes()).toBe(1); };
afterEach(() => vi.useRealTimers());

describe('host session: joining', () => {
  it('starts sharing at hello and gives each join its own peer', () => {
    expect(session.snapshot()).toMatchObject({ phase: 'sharing', signaling: 'online', turn: 'ok', control: false });
    join(1);
    expect(peerOf(1).opts).toMatchObject({ guestId: gid(1), password: PW, roomId: ROOM, iceServers: SERVERS, track: { id: 'clone' } });
    expect(peerOf(1).start).toHaveBeenCalled();
    peerOf(1).opts.sendSignal({ t: 'cpace1', sid: 's', yHost: 'y' });
    expect(sig.sent.at(-1)).toEqual({ t: 'to', guestId: gid(1), payload: { t: 'cpace1', sid: 's', yHost: 'y' } });
    sig.opts.onMessage({ t: 'from', guestId: gid(1), payload: { t: 'cand', candidates: [] } });
    expect(peerOf(1).handleSignal).toHaveBeenCalledWith({ t: 'cand', candidates: [] });
    sig.opts.onMessage({ t: 'left', guestId: gid(1) });
    expect(peerOf(1).signalClosed).toHaveBeenCalled();
  });

  it('refuses another protocol version and junk guest ids', () => {
    join(1, 2);
    expect(sig.sent.at(-1)).toEqual({ t: 'reject', guestId: gid(1), reason: 'protocol' });
    sig.opts.onMessage({ t: 'join', guestId: 'bad id!', protocol: 1 });
    expect(peers).toHaveLength(0);
  });

  it('admits on a good password; backs off from the fifth wrong one', () => {
    join(1);
    peerOf(1).opts.onVerdict({ ok: true });
    expect(sig.sent.at(-1)).toEqual({ t: 'admit', guestId: gid(1) });
    for (let i = 2; i <= 6; i += 1) { join(i); peerOf(i).opts.onVerdict({ ok: false, reason: 'password' }); }
    expect(ofType(sig.sent, 'reject').map(r => r.retryAfter)).toEqual([undefined, undefined, undefined, undefined, 1]);
    join(7);
    expect(sig.sent.at(-1)).toEqual({ t: 'reject', guestId: gid(7), reason: 'busy', retryAfter: 1 });
    expect(peerOf(7)).toBeUndefined();
  });

  it('locks the room after 100 consecutive failures and says so once', () => {
    for (let i = 1; i <= 100; i += 1) { clock += 61_000; join(i); peerOf(i).opts.onVerdict({ ok: false, reason: 'password' }); peerOf(i).close('rejected'); }
    expect(events.filter(e => e.type === 'lockedOut')).toHaveLength(1);
    expect(session.snapshot().lockedOut).toBe(true);
    clock += 61_000;
    join(101);
    expect(sig.sent.at(-1)).toEqual({ t: 'reject', guestId: gid(101), reason: 'full' });
  });

  it('caps the room at 10 guests, one still connecting included', async () => {
    for (let i = 1; i < MAX_GUESTS; i += 1) await connectGuest(i);
    join(MAX_GUESTS);
    peerOf(MAX_GUESTS).opts.onVerdict({ ok: true });
    join(11);
    expect(sig.sent.at(-1)).toEqual({ t: 'reject', guestId: gid(11), reason: 'full', retryAfter: 30 });
    expect(peerOf(11)).toBeUndefined();
  });
});

describe('host session: connected guests', () => {
  it('greets a connected guest and numbers guests in order', async () => {
    session.statusFrame(FRAME);
    const p1 = await connectGuest(1);
    expect(p1.ctl[0]).toEqual({ t: 'session', protocol: 1, device: { label: 'ATS Mini', firmware: '2.42' }, control: false, commands: [...GUEST_COMMANDS], bands: ['ALL'], modes: ['AM', 'LSB', 'USB', 'FM'] });
    expect(p1.ctl[1]).toEqual({ t: 'lease', holder: null });
    expect(p1.states).toHaveLength(1);
    await connectGuest(2);
    expect(events).toEqual([{ type: 'guestJoined', label: 1 }, { type: 'guestJoined', label: 2 }]);
    expect(session.snapshot().guests.map(g => g.label)).toEqual([1, 2]);
  });

  it('forwards one state per status frame, and none while the radio is lost', async () => {
    const p1 = await connectGuest(1);
    session.statusFrame(FRAME);
    session.statusFrame({ ...FRAME, rssi: 43 });
    expect(p1.states.map(s => s.seq)).toEqual([1, 2]);
    session.radioLost();
    session.statusFrame(FRAME);
    expect(p1.states).toHaveLength(2);
    expect(p1.ctl.at(-1)).toEqual({ t: 'notice', kind: 'radioLost' });
    session.setControl(true);
    await p1.opts.onIntent({ t: 'cmd', id: 5, name: 'left' });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 5, ok: false, reason: 'radio' });
    expect(session.snapshot().guests[0].controlling).toBe(false);
    session.radioBack();
    expect(p1.ctl.at(-1)).toEqual({ t: 'notice', kind: 'radioBack' });
  });

  it('while the host has no list to give (radio.guestSlots null: its memory read is on its way), guests get no "none"', async () => {
    let known = null;
    guestSlots = () => known;
    await startSession();
    const p1 = await connectGuest(1);
    session.setControl(true);
    expect(p1.ctl.at(-1)).toEqual({ t: 'notice', kind: 'controlOn' });
    expect(p1.ctl.some(m => m.t === 'slots')).toBe(false);
    const p2 = await connectGuest(2); // joins while control is on
    expect(p2.ctl.some(m => m.t === 'slots')).toBe(false);
    known = [];
    session.slotsChanged(known); // the read is in: the radio has none
    expect(p1.ctl.at(-1)).toEqual({ t: 'slots', slots: [] });
    expect(p2.ctl.at(-1)).toEqual({ t: 'slots', slots: [] });
  });

  it('a guest joining with control on is given the slots after guestJoined (where the host starts the join read)', async () => {
    // The host: a settled empty list until the join's read goes out on guestJoined, then nothing to give.
    guestSlots = () => (events.some(e => e.type === 'guestJoined') ? null : []);
    await startSession();
    session.setControl(true);
    const p1 = await connectGuest(1);
    expect(events.map(e => e.type)).toContain('guestJoined');
    expect(p1.ctl.some(m => m.t === 'slots')).toBe(false); // no "none" ahead of that read
    session.slotsChanged([{ slotNumber: 5, band: '31M', frequency: 9_500_000, mode: 'AM', name: 'BBC' }]);
    expect(p1.ctl.at(-1)).toMatchObject({ t: 'slots', slots: [{ slotNumber: 5 }] });
  });

  it('refuses intents while control is off', async () => {
    const p1 = await connectGuest(1);
    await p1.opts.onIntent({ t: 'tune', id: 1, hz: 9_580_000 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 1, ok: false, reason: 'control' });
    expect(executor.tune).not.toHaveBeenCalled();
  });

  it('with control on: the first guest takes the lease, the second is refused, results go back', async () => {
    const p1 = await connectGuest(1);
    const p2 = await connectGuest(2);
    session.setControl(true);
    expect(p1.ctl.slice(-2)).toEqual([{ t: 'notice', kind: 'controlOn' }, { t: 'slots', slots }]);
    await p1.opts.onIntent({ t: 'tune', id: 7, hz: 9_580_000, mode: 'AM' });
    expect(executor.tune).toHaveBeenCalledWith(9_580_000, 'AM');
    expect(p1.ctl).toContainEqual({ t: 'lease', holder: gid(1), holderNumber: 1 });
    expect(p2.ctl).toContainEqual({ t: 'lease', holder: gid(1), holderNumber: 1 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 7, ok: true });
    await p2.opts.onIntent({ t: 'cmd', id: 1, name: 'nextBand' });
    expect(p2.ctl.at(-1)).toEqual({ t: 'result', id: 1, ok: false, reason: 'lease' });
    await p1.opts.onIntent({ t: 'recall', id: 8, slotNumber: 3 });
    expect(executor.recall).toHaveBeenCalledWith(slots[0]);
    executor.command.mockResolvedValueOnce({ ok: false, reason: 'not-ready' });
    await p1.opts.onIntent({ t: 'cmd', id: 9, name: 'nextBand' });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 9, ok: false, reason: 'not-ready' });
    expect(session.snapshot().guests[0].controlling).toBe(true);
  });

  it('refuses an out-of-band tune without counting it, and counts a slot the radio does not have', async () => {
    const p1 = await connectGuest(1);
    session.setControl(true);
    await p1.opts.onIntent({ t: 'tune', id: 1, hz: 50_000_000 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 1, ok: false, reason: 'range' });
    expect(p1.invalidCount).toBe(0);
    await p1.opts.onIntent({ t: 'recall', id: 2, slotNumber: 9 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 2, ok: false, reason: 'slot' });
    expect(p1.invalidCount).toBe(1);
    expect(executor.tune).not.toHaveBeenCalled();
  });

  it('answers with the documented reasons only: a throw or an unlisted reason becomes "error"', async () => {
    const p1 = await connectGuest(1);
    session.setControl(true);
    executor.command.mockRejectedValueOnce(new Error('Port closed: /dev/cu.usbmodem1101'));
    await p1.opts.onIntent({ t: 'cmd', id: 1, name: 'left' });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 1, ok: false, reason: 'error' });
    executor.tune.mockRejectedValueOnce(new Error('boom'));
    await p1.opts.onIntent({ t: 'tune', id: 2, hz: 9_580_000 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 2, ok: false, reason: 'error' });
    executor.recall.mockResolvedValueOnce({ ok: false, reason: 'reboot' });
    await p1.opts.onIntent({ t: 'recall', id: 3, slotNumber: 3 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 3, ok: false, reason: 'error' });
    executor.tune.mockResolvedValueOnce({ ok: false, reason: 'partial' });
    await p1.opts.onIntent({ t: 'tune', id: 4, hz: 9_580_000 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 4, ok: false, reason: 'partial' });
  });

  it('take control back, control off and a leaving holder all free the lease', async () => {
    const p1 = await connectGuest(1);
    const p2 = await connectGuest(2);
    session.setControl(true);
    await p1.opts.onIntent({ t: 'cmd', id: 1, name: 'left' });
    expect(session.takeControlBack()).toBe(gid(1));
    expect(p2.ctl.at(-1)).toEqual({ t: 'lease', holder: null });
    await p2.opts.onIntent({ t: 'cmd', id: 2, name: 'left' });
    session.setControl(false);
    expect(p1.ctl.slice(-3)).toEqual([{ t: 'notice', kind: 'controlOff' }, { t: 'slots', slots: [] }, { t: 'lease', holder: null }]);
    session.setControl(true);
    await p2.opts.onIntent({ t: 'cmd', id: 3, name: 'left' });
    p2.close('failed');
    expect(p1.ctl.at(-1)).toEqual({ t: 'lease', holder: null });
    expect(events.at(-1)).toEqual({ type: 'guestLeft', label: 2, reason: 'failed' });
  });

  it('frees an idle lease on the next status frame', async () => {
    const p1 = await connectGuest(1);
    session.setControl(true);
    await p1.opts.onIntent({ t: 'cmd', id: 1, name: 'left' });
    clock += 2 * 60 * 1000;
    session.statusFrame(FRAME);
    expect(p1.ctl.at(-1)).toEqual({ t: 'lease', holder: null });
  });

  it('a release that finds the holder already idled out still tells everyone the lease is free, once', async () => {
    const p1 = await connectGuest(1);
    const p2 = await connectGuest(2);
    session.setControl(true);
    await p1.opts.onIntent({ t: 'cmd', id: 1, name: 'left' });
    clock += 2 * 60 * 1000;
    const before = p2.ctl.filter(m => m.t === 'lease').length;
    await p1.opts.onIntent({ t: 'release' });
    expect(p2.ctl.at(-1)).toEqual({ t: 'lease', holder: null });
    await p1.opts.onIntent({ t: 'release' });
    expect(p2.ctl.filter(m => m.t === 'lease')).toHaveLength(before + 1);
  });

  it('refreshes each guest\'s path and round trip every PATH_POLL_MS', async () => {
    const p1 = await connectGuest(1);
    expect(session.snapshot().guests[0]).toMatchObject({ path: null, rttMs: null });
    p1.pathValue = { path: 'relay', rttMs: 210 };
    await vi.advanceTimersByTimeAsync(PATH_POLL_MS);
    expect(session.snapshot().guests[0]).toMatchObject({ path: 'relay', rttMs: 210 });
    expect(snaps.at(-1).guests[0]).toMatchObject({ path: 'relay', rttMs: 210 });
    p1.pathValue = { path: 'direct', rttMs: 25 };
    await vi.advanceTimersByTimeAsync(PATH_POLL_MS);
    expect(session.snapshot().guests[0]).toMatchObject({ path: 'direct', rttMs: 25 });
  });

  it('numbers states with a strictly increasing integer seq, a late joiner included', async () => {
    const p1 = await connectGuest(1);
    session.statusFrame(FRAME);
    session.statusFrame(FRAME);
    const p2 = await connectGuest(2);
    session.statusFrame(FRAME);
    const seqs = [...p1.states, ...p2.states].map(s => s.seq);
    expect(seqs.every(Number.isInteger)).toBe(true);
    expect(p1.states.map(s => s.seq)).toEqual([...p1.states.map(s => s.seq)].sort((a, b) => a - b));
    expect(new Set(p1.states.map(s => s.seq)).size).toBe(p1.states.length);
    expect(p2.states[0].seq).toBeGreaterThan(p1.states[1].seq);
    expect(p2.states[1].seq).toBeGreaterThan(p2.states[0].seq);
  });

  it('kicks a guest', async () => {
    const p1 = await connectGuest(1);
    session.kick(gid(1));
    expect(p1.closed).toBe('kicked');
    expect(session.snapshot().guests).toEqual([]);
  });

  it('replaces the audio track on every peer and tells guests the audio is back', async () => {
    const p1 = await connectGuest(1);
    session.audioLost();
    expect(p1.ctl.at(-1)).toEqual({ t: 'notice', kind: 'audioLost' });
    expect(events.at(-1)).toEqual({ type: 'audioLost' });
    await session.replaceTrack({ id: 'new' });
    expect(p1.replaceTrack).toHaveBeenCalledWith({ id: 'new' });
    expect(p1.ctl.at(-1)).toEqual({ t: 'notice', kind: 'audioBack' });
  });
});

describe('host session: server and TURN', () => {
  it('announces a deploy only when a reconnect brought a new version', () => {
    sig.opts.onHello({ version: 'v1', iceServers: SERVERS, turnError: null, first: false, versionChanged: false });
    expect(events).toEqual([]);
    sig.opts.onHello({ version: 'v2', iceServers: SERVERS, turnError: null, first: false, versionChanged: true });
    expect(events).toEqual([{ type: 'deploy' }]);
  });

  it('says the server is unreachable after 10 s of reconnecting, and when it is back', () => {
    sig.opts.onStatus({ status: 'reconnecting' });
    vi.advanceTimersByTime(SIGNALING_LOST_NOTICE_MS - 1);
    sig.opts.onStatus({ status: 'online' });
    expect(events).toEqual([]);
    sig.opts.onStatus({ status: 'reconnecting' });
    vi.advanceTimersByTime(SIGNALING_LOST_NOTICE_MS);
    sig.opts.onStatus({ status: 'online' });
    expect(events).toEqual([{ type: 'signalingLost' }, { type: 'signalingBack' }]);
  });

  it('warns when TURN is unavailable, retries, and restarts relayed guests on new credentials', async () => {
    hello = { iceServers: [{ urls: 'stun:x' }], turnError: 'http-500' };
    await startSession();
    expect(events).toEqual([{ type: 'turnUnavailable' }]);
    expect(session.snapshot().turn).toBe('unavailable');
    const direct = await connectGuest(1);
    const relayed = await connectGuest(2);
    relayed.pathValue = { path: 'relay', rttMs: 240 };
    vi.advanceTimersByTime(TURN_RETRY_MS[0]);
    expect(sig.sent.at(-1)).toEqual({ t: 'turn-refresh' });
    sig.opts.onMessage({ t: 'turn', iceServers: SERVERS });
    await vi.waitFor(() => expect(relayed.restarts).toBe(1));
    expect(direct.restarts).toBe(0);
    expect(direct.servers).toEqual(SERVERS);
    expect(session.snapshot().turn).toBe('ok');
  });

  it('backs off when the room says TURN was asked for too soon', () => {
    untilRenewal();
    sig.opts.onMessage({ t: 'error', code: 'turn-limit' });
    vi.advanceTimersByTime(TURN_RETRY_MS[0] - 1);
    expect(refreshes()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(refreshes()).toBe(2);
  });

  it('a `left` for a guest it does not know is a no-op', () => {
    const sent = sig.sent.length;
    const eventCount = events.length;
    expect(() => sig.opts.onMessage({ t: 'left', guestId: gid(9) })).not.toThrow();
    expect(sig.sent).toHaveLength(sent);
    expect(events).toHaveLength(eventCount);
    expect(peers).toHaveLength(0);
  });

  it('hostile or malformed frames from the room change nothing, and move no TURN renewal', () => {
    const sent = sig.sent.length;
    const hostile = [
      null, undefined, 5, 'join', [], [{ t: 'join' }],
      {}, { t: 5 }, { t: '__proto__' }, { t: 'constructor' }, { t: 'toString' }, { t: 'hasOwnProperty' }, { t: 'nope' },
      { t: 'join', guestId: 'bad id!', protocol: 1 }, { t: 'join', guestId: gid(1) }, { t: 'join', guestId: gid(1), protocol: '1' },
      { t: 'join', guestId: gid(1), protocol: 1, extra: true }, { t: 'join', guestId: ['x'], protocol: 1 },
      { t: 'from', guestId: gid(1), payload: null }, { t: 'from', guestId: gid(1), payload: [] }, { t: 'from', guestId: 'x', payload: {} },
      { t: 'left' }, { t: 'left', guestId: null }, { t: 'left', guestId: gid(1), extra: 1 },
      { t: 'error' }, { t: 'error', code: 5 }, { t: 'error', code: ['turn-limit'] }, { t: 'error', code: 'turn-limit', extra: 1 },
    ];
    for (const msg of hostile) expect(() => sig.opts.onMessage(msg)).not.toThrow();
    expect(peers).toHaveLength(0);
    expect(sig.sent).toHaveLength(sent);
    expect(events).toEqual([]);
    expect(session.snapshot()).toMatchObject({ turn: 'ok', guests: [] });
    vi.advanceTimersByTime(TURN_RETRY_MS[0]);
    expect(refreshes()).toBe(0);
  });

  it('malformed or unsolicited turn frames move nothing; the renewal stays where the hello put it', async () => {
    const p1 = await connectGuest(1);
    const frames = [
      { t: 'turn', iceServers: null }, { t: 'turn', iceServers: {} }, { t: 'turn', iceServers: [null] }, { t: 'turn', iceServers: [[]] },
      { t: 'turn', iceServers: [{ urls: 5 }] }, { t: 'turn', iceServers: [], turnError: 5 },
      // Well-formed, but the room only ever sends these in reply to a turn-refresh.
      { t: 'turn', iceServers: [{ urls: 'stun:x' }], turnError: 'http-500' }, { t: 'turn', iceServers: [{ urls: 'turn:other', username: 'a', credential: 'b' }] },
      { t: 'error', code: 'turn-limit' },
    ];
    for (const msg of frames) expect(() => sig.opts.onMessage(msg)).not.toThrow();
    expect(p1.servers).toBeNull();
    expect(events.filter(e => e.type === 'turnUnavailable')).toEqual([]);
    expect(session.snapshot().turn).toBe('ok');
    vi.advanceTimersByTime(TURN_RETRY_MS[0]);
    expect(refreshes()).toBe(0);
    vi.advanceTimersByTime(TTL_MS - TURN_RENEW_BEFORE_MS - TURN_RETRY_MS[0]);
    expect(refreshes()).toBe(1);
  });

  it('a repeated signaling status announces nothing twice', () => {
    sig.opts.onStatus({ status: 'reconnecting' });
    sig.opts.onStatus({ status: 'reconnecting' });
    vi.advanceTimersByTime(SIGNALING_LOST_NOTICE_MS);
    sig.opts.onStatus({ status: 'reconnecting' });
    vi.advanceTimersByTime(SIGNALING_LOST_NOTICE_MS);
    sig.opts.onStatus({ status: 'online' });
    sig.opts.onStatus({ status: 'online' });
    expect(events).toEqual([{ type: 'signalingLost' }, { type: 'signalingBack' }]);
    sig.opts.onStatus({ status: 'expired' });
    sig.opts.onStatus({ status: 'expired' });
    sig.opts.onStatus({ status: 'failed' });
    expect(events.filter(e => e.type === 'expired')).toHaveLength(1);
  });

  it('when the room expires, current guests stay and pending joins end', async () => {
    const p1 = await connectGuest(1);
    join(2);
    sig.opts.onStatus({ status: 'expired' });
    expect(events.at(-1)).toEqual({ type: 'expired' });
    expect(peerOf(2).closed).toBe('stopped');
    expect(p1.closed).toBe(null);
  });
});

describe('host session: stop', () => {
  it('the tab going away tells every guest at once', async () => {
    const p1 = await connectGuest(1);
    session.notifyStopping();
    expect(p1.ctl.at(-1)).toEqual({ t: 'notice', kind: 'stopping' });
  });


  it('tells guests, waits for the notice to leave, then closes everything', async () => {
    const p1 = await connectGuest(1);
    const done = session.stop();
    expect(p1.ctl.at(-1)).toEqual({ t: 'notice', kind: 'stopping' });
    expect(sig.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(STOP_FLUSH_MS);
    await done;
    expect(p1.closed).toBe('stopped');
    expect(sig.close).toHaveBeenCalled();
    expect(session.snapshot().phase).toBe('stopped');
  });
});

describe('host session: edge cases', () => {
  it('after stop(), late signaling callbacks arm nothing and fire nothing', async () => {
    await connectGuest(1);
    const done = session.stop();
    const before = events.length;
    sig.opts.onMessage({ t: 'turn', iceServers: SERVERS });
    sig.opts.onMessage({ t: 'error', code: 'turn-limit' });
    sig.opts.onStatus({ status: 'reconnecting' });
    sig.opts.onHello({ version: 'v1', iceServers: SERVERS, turnError: null, first: false, versionChanged: false });
    vi.advanceTimersByTime(STOP_FLUSH_MS);
    await done;
    vi.advanceTimersByTime(12 * 60 * 60 * 1000);
    expect(events.slice(before)).toEqual([{ type: 'stopped' }]);
    expect(sig.sent.filter(m => m.t === 'turn-refresh')).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a second stop() returns the first promise, resolved only after teardown; no guestLeft per guest', async () => {
    const p1 = await connectGuest(1);
    const a = session.stop();
    const b = session.stop();
    expect(b).toBe(a);
    let resolved = false;
    b.then(() => { resolved = true; });
    await Promise.resolve();
    expect(resolved).toBe(false);
    vi.advanceTimersByTime(STOP_FLUSH_MS);
    await b;
    expect(p1.closed).toBe('stopped');
    expect(sig.close).toHaveBeenCalled();
    expect(events.filter(e => e.type === 'guestLeft')).toEqual([]);
    expect(events.filter(e => e.type === 'stopped')).toHaveLength(1);
  });

  describe('a tune waiting in the queue is re-authorised when it runs', () => {
    async function twoTunes() {
      const p1 = await connectGuest(1);
      session.setControl(true);
      let release;
      executor.tune.mockImplementationOnce(() => new Promise(r => { release = () => r({ ok: true }); }));
      const first = p1.opts.onIntent({ t: 'tune', id: 1, hz: 9_580_000 });
      await Promise.resolve();
      const second = p1.opts.onIntent({ t: 'tune', id: 2, hz: 9_600_000 });
      await Promise.resolve();
      return { p1, first, second, release: () => release() };
    }
    it.each([
      ['stop()', () => { session.stop(); }, 'control'],
      ['setControl(false)', () => session.setControl(false), 'control'],
      ['takeControlBack()', () => session.takeControlBack(), 'lease'],
    ])('%s', async (_name, act, reason) => {
      const { p1, first, second, release } = await twoTunes();
      act();
      release();
      await first;
      await second;
      expect(executor.tune).toHaveBeenCalledTimes(1);
      expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 2, ok: false, reason });
    });
  });

  it('a kicked guest loses the lease at once and its intents are refused during the flush', async () => {
    const p1 = await connectGuest(1);
    const p2 = await connectGuest(2);
    session.setControl(true);
    await p1.opts.onIntent({ t: 'cmd', id: 1, name: 'left' });
    p1.kick = function kick() { /* the real one closes after KICK_FLUSH_MS */ };
    session.kick(gid(1));
    expect(p2.ctl.at(-1)).toEqual({ t: 'lease', holder: null });
    executor.command.mockClear();
    await p1.opts.onIntent({ t: 'cmd', id: 2, name: 'left' });
    expect(executor.command).not.toHaveBeenCalled();
    expect(p1.ctl.at(-1)).toMatchObject({ t: 'result', id: 2, ok: false });
  });

  it('renews TURN 30 min before the TTL; without a reply it retries 5.5, 10, 13 min, all before the credentials expire', () => {
    expect(TURN_RENEW_BEFORE_MS).toBe(30 * 60 * 1000);
    expect(TURN_RENEW_BEFORE_MS).toBeLessThan(TTL_MS);
    expect(TURN_RETRY_MS.reduce((a, b) => a + b, 0)).toBeLessThan(TURN_RENEW_BEFORE_MS);
    const ttl = TTL_MS;
    vi.advanceTimersByTime(ttl - TURN_RENEW_BEFORE_MS - 1);
    expect(refreshes()).toBe(0);
    vi.advanceTimersByTime(1);
    expect(refreshes()).toBe(1);
    let n = 1;
    for (const wait of [...TURN_RETRY_MS, TURN_RETRY_MS.at(-1)]) {
      vi.advanceTimersByTime(wait - 1);
      expect(refreshes()).toBe(n);
      vi.advanceTimersByTime(1);
      n += 1;
      expect(refreshes()).toBe(n);
    }
    sig.opts.onMessage({ t: 'turn', iceServers: SERVERS });
    vi.advanceTimersByTime(ttl - TURN_RENEW_BEFORE_MS - 1);
    expect(refreshes()).toBe(n);
    vi.advanceTimersByTime(1);
    expect(refreshes()).toBe(n + 1);
  });

  it('a malformed turn reply keeps the current servers and retries', async () => {
    const p1 = await connectGuest(1);
    untilRenewal();
    sig.opts.onMessage({ t: 'turn', iceServers: [{ urls: 5 }] });
    expect(p1.servers).toBeNull();
    expect(session.snapshot().turn).toBe('ok');
    vi.advanceTimersByTime(TURN_RETRY_MS[0]);
    expect(refreshes()).toBe(2);
  });

  it('truncates an oversized server list instead of refusing the frame', async () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ urls: `turn:t${i}`, username: 'u', credential: 'c' }));
    const p1 = await connectGuest(1);
    untilRenewal();
    sig.opts.onMessage({ t: 'turn', iceServers: many });
    expect(p1.servers).toHaveLength(8);
  });

  it('a malformed first hello falls back to STUN only', async () => {
    hello = { iceServers: 'nope', turnError: null };
    await startSession();
    expect(session.snapshot().turn).toBe('unavailable');
    join(1);
    expect(peerOf(1).opts.iceServers).toEqual([{ urls: ['stun:stun.cloudflare.com:3478'] }]);
  });

  it('a throwing radio accessor or onChange never becomes an unhandled rejection', async () => {
    const p1 = await connectGuest(1);
    session.setControl(true);
    const radioSlots = vi.spyOn(slots, 'find').mockImplementation(() => { throw new Error('x'); });
    await p1.opts.onIntent({ t: 'recall', id: 1, slotNumber: 3 });
    expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 1, ok: false, reason: 'error' });
    radioSlots.mockRestore();
    const seen = [];
    const onUnhandled = e => seen.push(e);
    process.on('unhandledRejection', onUnhandled);
    snaps.push = () => { throw new Error('onChange'); };
    sig.opts.onMessage({ t: 'turn', iceServers: SERVERS });
    vi.useRealTimers();
    await new Promise(r => setImmediate(r));
    process.off('unhandledRejection', onUnhandled);
    expect(seen).toEqual([]);
  });

  it('a rejected join frees its place under the 10-guest cap', async () => {
    for (let i = 1; i < MAX_GUESTS; i += 1) await connectGuest(i);
    join(MAX_GUESTS);
    peerOf(MAX_GUESTS).opts.onVerdict({ ok: false, reason: 'password' });
    join(11);
    expect(peerOf(11)).toBeDefined();
    expect(sig.sent.filter(m => m.t === 'reject' && m.reason === 'full')).toEqual([]);
  });
});

describe('host session: more edge cases', () => {
  const STUN_ONLY = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
  const failedMint = () => sig.opts.onMessage({ t: 'turn', iceServers: [{ urls: 'stun:x' }], turnError: 'http-500' });

  it('a failed refresh keeps the still-valid TURN list: nothing pushed to guests, no warning, and it retries', async () => {
    const p1 = await connectGuest(1);
    untilRenewal();
    failedMint();
    expect(p1.servers).toBeNull();
    expect(session.snapshot().turn).toBe('ok');
    expect(events.filter(e => e.type === 'turnUnavailable')).toEqual([]);
    join(2);
    expect(peerOf(2).opts.iceServers).toEqual(SERVERS);
    vi.advanceTimersByTime(TURN_RETRY_MS[0] - 1);
    expect(refreshes()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(refreshes()).toBe(2);
  });

  it('a reclaim hello whose mint failed, or that is malformed, keeps the still-valid TURN list', async () => {
    const p1 = await connectGuest(1);
    vi.advanceTimersByTime(20 * 60 * 1000);
    sig.opts.onHello({ version: 'v1', iceServers: [{ urls: 'stun:x' }], turnError: 'http-500', first: false, versionChanged: false });
    expect(p1.servers).toBeNull();
    expect(session.snapshot().turn).toBe('ok');
    join(2);
    expect(peerOf(2).opts.iceServers).toEqual(SERVERS);
    // The reclaim was a mint attempt: the next comes after the room's window, not at the next renewal.
    vi.advanceTimersByTime(TURN_RETRY_MS[0]);
    expect(refreshes()).toBe(1);
    sig.opts.onHello({ version: 'v1', iceServers: 'nope', turnError: null, first: false, versionChanged: false });
    expect(p1.servers).toBeNull();
    expect(session.snapshot().turn).toBe('ok');
    expect(events.filter(e => e.type === 'turnUnavailable')).toEqual([]);
  });

  it('falls back to STUN only, warns and tells the guests once the last good list has expired; a later mint brings TURN back', async () => {
    const p1 = await connectGuest(1);
    untilRenewal();
    failedMint();
    let waited = TTL_MS - TURN_RENEW_BEFORE_MS;
    for (const wait of TURN_RETRY_MS) { vi.advanceTimersByTime(wait); waited += wait; failedMint(); }
    expect(session.snapshot().turn).toBe('ok');
    expect(p1.servers).toBeNull();
    vi.advanceTimersByTime(TTL_MS - waited - 1);
    expect(session.snapshot().turn).toBe('ok');
    vi.advanceTimersByTime(1);
    expect(session.snapshot().turn).toBe('unavailable');
    expect(events.filter(e => e.type === 'turnUnavailable')).toHaveLength(1);
    expect(p1.servers).toEqual(STUN_ONLY);
    join(2);
    expect(peerOf(2).opts.iceServers).toEqual(STUN_ONLY);
    const before = refreshes();
    vi.advanceTimersByTime(TURN_RETRY_MS.at(-1));
    expect(refreshes()).toBe(before + 1);
    sig.opts.onMessage({ t: 'turn', iceServers: SERVERS });
    expect(session.snapshot().turn).toBe('ok');
    expect(p1.servers).toEqual(SERVERS);
  });

  it('stop() settles and closes the room even when onChange throws and a peer’s close throws', async () => {
    const p1 = await connectGuest(1);
    const p2 = await connectGuest(2);
    p1.close = () => { throw new Error('close'); };
    snaps.push = () => { throw new Error('onChange'); };
    const done = session.stop();
    vi.advanceTimersByTime(STOP_FLUSH_MS);
    let settled = false;
    done.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
    expect(p2.closed).toBe('stopped');
    expect(sig.close).toHaveBeenCalled();
    expect(events.at(-1)).toEqual({ type: 'stopped' });
    expect(session.snapshot().guests).toEqual([]);
  });

  it('a throwing onEvent cannot leave a guest that left in the snapshot', async () => {
    const p1 = await connectGuest(1);
    events.push = () => { throw new Error('onEvent'); };
    expect(() => p1.close('failed')).not.toThrow();
    expect(snaps.at(-1).guests).toEqual([]);
    expect(session.snapshot().guests).toEqual([]);
  });

  it('a throwing onChange or onEvent is reported through reportError, not lost', async () => {
    const reported = vi.fn();
    vi.stubGlobal('reportError', reported);
    try {
      const boomChange = new Error('onChange');
      const boomEvent = new Error('onEvent');
      const p1 = await connectGuest(1);
      snaps.push = () => { throw boomChange; };
      events.push = () => { throw boomEvent; };
      p1.close('failed');
      expect(reported).toHaveBeenCalledWith(boomChange);
      expect(reported).toHaveBeenCalledWith(boomEvent);
    } finally { vi.unstubAllGlobals(); }
  });

  it('a kicked guest is reported as kicked even if it closes ctl during the flush', async () => {
    const p1 = await connectGuest(1);
    p1.kick = function kick() { /* the real one closes after KICK_FLUSH_MS */ };
    session.kick(gid(1));
    p1.close('left');
    expect(events.at(-1)).toEqual({ type: 'guestLeft', label: 1, reason: 'kicked' });
  });

  describe('a recall goes through the tune queue', () => {
    async function tuneThenRecall() {
      const p1 = await connectGuest(1);
      session.setControl(true);
      let release;
      executor.tune.mockImplementationOnce(() => new Promise(r => { release = () => r({ ok: true }); }));
      const tune = p1.opts.onIntent({ t: 'tune', id: 1, hz: 9_580_000 });
      await Promise.resolve();
      const recall = p1.opts.onIntent({ t: 'recall', id: 2, slotNumber: 3 });
      await Promise.resolve();
      return { p1, tune, recall, release: () => release() };
    }

    it('waits for the running tune, then runs', async () => {
      const { p1, tune, recall, release } = await tuneThenRecall();
      expect(executor.recall).not.toHaveBeenCalled();
      release();
      await tune;
      await recall;
      expect(executor.recall).toHaveBeenCalledWith(slots[0]);
      expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 2, ok: true });
    });

    it('is re-authorised when it runs: control off meanwhile refuses it', async () => {
      const { p1, tune, recall, release } = await tuneThenRecall();
      session.setControl(false);
      release();
      await tune;
      await recall;
      expect(executor.recall).not.toHaveBeenCalled();
      expect(p1.ctl.at(-1)).toEqual({ t: 'result', id: 2, ok: false, reason: 'control' });
    });

    it('a newer tune supersedes a waiting recall', async () => {
      const { p1, tune, recall, release } = await tuneThenRecall();
      const later = p1.opts.onIntent({ t: 'tune', id: 3, hz: 9_600_000 });
      await Promise.resolve();
      release();
      await Promise.all([tune, recall, later]);
      expect(executor.recall).not.toHaveBeenCalled();
      expect(p1.ctl).toContainEqual({ t: 'result', id: 2, ok: false, reason: 'superseded' });
      expect(executor.tune).toHaveBeenLastCalledWith(9_600_000, null);
    });
  });

  it('a path poll that resolves after stop() reports nothing', async () => {
    const p1 = await connectGuest(1);
    let resolvePath = null;
    p1.path = () => new Promise(r => { resolvePath = r; });
    vi.advanceTimersByTime(PATH_POLL_MS);
    expect(resolvePath).toBeTypeOf('function');
    const done = session.stop();
    vi.advanceTimersByTime(STOP_FLUSH_MS);
    await done;
    const count = snaps.length;
    resolvePath({ path: 'relay', rttMs: 99 });
    await vi.advanceTimersByTimeAsync(0);
    expect(snaps).toHaveLength(count);
    expect(vi.getTimerCount()).toBe(0);
  });
});
