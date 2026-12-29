// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAC_LABEL_REANSWER, MAC_LABEL_REOFFER, confirmationKeys, respond, startInitiator } from '@/bridge/cpace';
import { ANNOUNCE_WAIT_MS, OWN_TURN_MARGIN_MS, createGuestSession } from '@/bridge/guest/guestSession';
import { BACKOFF_MS, HOST_RETRY_MS } from '@/bridge/guest/guestState';
import { COMMAND_FIELDS } from '@/bridge/guest/guestSession';
import { JoinError } from '@/bridge/guest/signal';
import { KEEPALIVE_SRC } from '@/bridge/guest/playback';
import { sdpMac, verifySdpMac } from '@/bridge/rtc';
import { FakeMetadata, FakePeer, PASSWORD, ROOM, fakeAudio, fakeNav, flush } from './fakes';

const SESSION = { t: 'session', protocol: 1, device: { label: 'ATS Mini', firmware: '2.42' }, control: true, commands: ['left', 'right', 'nextBand', 'previousBand'], bands: ['31 m'], modes: ['AM', 'LSB', 'USB', 'FM'] };
const frame = (seq, extra = {}) => ({ t: 'state', seq, frequencyHz: 9580000, mode: 'AM', bandName: '31 m', stepIdx: 5, bandwidthIdx: 4, agcIdx: 0, rssi: 42, snr: 18, ...extra });

function keyPair() {
  const host = startInitiator({ password: PASSWORD, roomId: ROOM });
  const guest = respond({ password: PASSWORD, roomId: ROOM, sid: host.sid, yHost: host.yHost });
  return { keys: confirmationKeys(guest.isk), transcript: { sid: host.sid, yHost: host.yHost, yGuest: guest.yGuest } };
}

function makeLink({ early = { ctl: [], state: [] }, ownTurn = null } = {}) {
  const pc = new FakePeer({});
  const channels = { state: pc.createDataChannel('state'), ctl: pc.createDataChannel('ctl') };
  pc.connect();
  return { pc, channels, guestId: 'me00000001', ...keyPair(), ownTurn, takeEarly: () => early };
}

/** A session with a scripted join(): each call waits until the test settles it. */
function setup({ roomId = ROOM, nav = fakeNav(), audio = fakeAudio(), keepAlive = fakeAudio(), random = () => 0 } = {}) {
  const calls = [];
  const join = vi.fn(opts => new Promise((resolve, reject) => { calls.push({ opts, resolve, reject }); }));
  const win = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const session = createGuestSession({ roomId, deps: { join, win, nav, doc, random, MediaMetadataImpl: FakeMetadata } });
  session.bindMedia({ audio, keepAlive });
  const snap = () => session.getSnapshot();
  /** Resolve the current attempt with a link, the host's opening messages already sent. */
  async function connect(link = makeLink()) {
    const call = calls.at(-1);
    call.opts.onStep('password');
    call.opts.onTrack({ id: 'remote' });
    call.resolve(link);
    await flush();
    link.channels.ctl.receive(SESSION);
    link.channels.ctl.receive({ t: 'lease', holder: null });
    return link;
  }
  return { session, snap, calls, join, connect, audio, keepAlive, nav, win, doc };
}

beforeEach(() => { FakePeer.instances = []; });
afterEach(() => vi.useRealTimers());

describe('guest session', () => {
  it('touches nothing until it is used (safe to create during render)', () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const win = new EventTarget();
    const spies = [vi.spyOn(doc, 'addEventListener'), vi.spyOn(win, 'addEventListener')];
    const join = vi.fn();
    createGuestSession({ roomId: ROOM, deps: { join, win, doc, nav: fakeNav() } });
    expect(spies.map(spy => spy.mock.calls.length)).toEqual([0, 0]);
    expect(join).not.toHaveBeenCalled();
  });

  it('leaves like Disconnect when the page goes away, and still works afterwards', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    s.session.dispose();
    expect(link.pc.closed).toBe(true);
    expect(s.snap().phase).toBe('password');
    s.session.connect(PASSWORD);
    expect(s.join).toHaveBeenCalledTimes(2);
  });

  it('refuses to do anything with an invalid link', () => {
    const s = setup({ roomId: 'nope' });
    s.session.connect(PASSWORD);
    expect(s.snap().phase).toBe('invalid');
    expect(s.join).not.toHaveBeenCalled();
  });

  it('unlocks audio in the click, joins, plays the stream and keeps the password out of the snapshot', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    // Synchronously, before any await: both elements were asked to play.
    expect(s.audio.plays).toBe(1);
    expect(s.keepAlive.src).toBe(KEEPALIVE_SRC);
    expect(s.snap()).toMatchObject({ phase: 'connecting', step: 'server', attempt: 1 });
    await s.connect();
    expect(s.snap()).toMatchObject({ phase: 'listening', guestId: 'me00000001', playback: { playing: true, needsTap: false } });
    expect(s.audio.srcObject).toEqual({ id: 'remote' });
    expect(s.snap().listener.session.device.firmware).toBe('2.42');
    expect(s.nav.mediaSession.playbackState).toBe('playing');
    expect(JSON.stringify(s.snap())).not.toContain(PASSWORD);
    expect(s.join.mock.calls[0][0]).toMatchObject({ roomId: ROOM, password: PASSWORD });
  });

  it('replays the messages that arrived before the hand-over', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = makeLink({ early: { ctl: [JSON.stringify(SESSION)], state: [JSON.stringify(frame(1))] } });
    s.calls[0].resolve(link);
    await flush();
    expect(s.snap().listener.session.control).toBe(true);
    expect(s.snap().listener.state.frequencyHz).toBe(9580000);
  });

  it('asks for a tap when the browser will not play, and plays on it', async () => {
    const audio = fakeAudio({ refuse: 'NotAllowedError' });
    const s = setup({ audio });
    s.session.connect(PASSWORD);
    await s.connect();
    expect(s.snap().playback).toMatchObject({ playing: false, needsTap: true });
    audio.refuse = null;
    expect(await s.session.play()).toBe(true);
    expect(s.snap().playback).toMatchObject({ playing: true, needsTap: false });
    s.session.pause();
    expect(s.snap().playback).toMatchObject({ playing: false, needsTap: false });
  });

  it('shows a wrong password on the form and stops the keep-alive', async () => {
    const s = setup();
    s.session.connect('not-the-password-1');
    s.calls[0].reject(new JoinError('password', { retryAfter: 4 }));
    await flush();
    expect(s.snap()).toMatchObject({ phase: 'password', error: { kind: 'password' } });
    expect(s.keepAlive.getAttribute('src')).toBe(null);
    expect(s.join).toHaveBeenCalledTimes(1);
  });

  it('retries a dropped handshake after the backoff, and waits for an away host', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    s.calls[0].reject(new JoinError('dropped'));
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0] - 1);
    expect(s.join).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.join).toHaveBeenCalledTimes(2);
    s.calls[1].reject(new JoinError('hostOffline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.snap().phase).toBe('waitingHost');
    await vi.advanceTimersByTimeAsync(HOST_RETRY_MS);
    expect(s.join).toHaveBeenCalledTimes(3);
  });

  it('keeps retrying busy refusals without using up attempts, and ends up connected', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    for (let i = 0; i < 5; i += 1) {
      s.calls[i].reject(new JoinError('busy'));
      await vi.advanceTimersByTimeAsync(10000);
      expect(s.join).toHaveBeenCalledTimes(i + 2);
      expect(s.snap().phase).toBe('connecting');
    }
    await s.connect();
    expect(s.snap()).toMatchObject({ phase: 'listening', error: null });
  });

  it('adds up to a second of jitter to every scheduled retry, on top of the server’s wait', async () => {
    vi.useFakeTimers();
    for (const [random, jitter] of [[() => 0, 0], [() => 0.5, 500], [() => 0.999999, 999]]) {
      const s = setup({ random });
      s.session.connect(PASSWORD);
      s.calls[0].reject(new JoinError('busy', { retryAfter: 5 }));
      await vi.advanceTimersByTimeAsync(5000 + jitter - 1);
      expect(s.join).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(s.join).toHaveBeenCalledTimes(2);
    }
    // The immediate re-join after a loss is spread too.
    const s = setup({ random: () => 0.25 });
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.pc.setState('failed');
    await vi.advanceTimersByTimeAsync(249);
    expect(s.join).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.join).toHaveBeenCalledTimes(2);
  });

  it('draws its jitter from Math.random by default, within [0, 1000)', async () => {
    vi.useFakeTimers();
    const draw = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const calls = [];
    const join = vi.fn(opts => new Promise((resolve, reject) => { calls.push({ opts, resolve, reject }); }));
    const session = createGuestSession({ roomId: ROOM, deps: { join, win: new EventTarget(), nav: fakeNav(), doc: Object.assign(new EventTarget(), { visibilityState: 'visible' }) } });
    session.connect(PASSWORD);
    calls[0].reject(new JoinError('dropped'));
    await vi.advanceTimersByTimeAsync(BACKOFF_MS[0] + 499);
    expect(join).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(join).toHaveBeenCalledTimes(2);
    draw.mockRestore();
  });

  it('does not start an attempt while offline, and goes on when the browser is back online', async () => {
    vi.useFakeTimers();
    const nav = fakeNav();
    const s = setup({ nav });
    s.session.connect(PASSWORD);
    const link = await s.connect();
    nav.onLine = false;
    link.pc.setState('failed');
    await vi.advanceTimersByTimeAsync(60000);
    expect(s.join).toHaveBeenCalledTimes(1);
    expect(s.snap()).toMatchObject({ phase: 'reconnecting', attempt: 0 });
    nav.onLine = true;
    s.win.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.join).toHaveBeenCalledTimes(2);
    s.win.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(s.join).toHaveBeenCalledTimes(2);
  });

  it('stops waiting for the network when the guest leaves', async () => {
    vi.useFakeTimers();
    const nav = fakeNav();
    nav.onLine = false;
    const s = setup({ nav });
    s.session.connect(PASSWORD);
    s.session.cancel();
    nav.onLine = true;
    s.win.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.join).not.toHaveBeenCalled();
  });

  it('cancels an attempt and goes back to the form', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    s.session.cancel();
    expect(s.calls[0].opts.signal.aborted).toBe(true);
    expect(s.snap().phase).toBe('password');
    s.calls[0].resolve(makeLink());
    await flush();
    expect(s.snap().phase).toBe('password');
    expect(FakePeer.instances.at(-1).closed).toBe(true);
  });

  it('sends a tune, announces its outcome, and shows a refusal next to the control', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    const tune = s.session.tune(9420000, 'AM');
    const sent = link.channels.ctl.sent.at(-1);
    expect(sent).toEqual({ t: 'tune', hz: 9420000, mode: 'AM', id: 1 });
    link.channels.ctl.receive({ t: 'result', id: 1, ok: true });
    expect(await tune).toEqual({ ok: true, reason: null });
    expect(s.snap().announcement).toMatchObject({ key: 'tuned', hz: 9420000, mode: 'AM' });
    link.channels.ctl.receive({ t: 'lease', holder: 'other00001' });
    const refused = s.session.tune(7200000);
    link.channels.ctl.receive({ t: 'result', id: 2, ok: false, reason: 'lease' });
    await refused;
    expect(s.snap().refusal).toMatchObject({ group: 'tune', key: 'lease', number: null });
  });

  it('announces a command’s effect once the radio reports it', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.channels.state.receive(frame(1));
    const cmd = s.session.command('nextBand');
    link.channels.ctl.receive({ t: 'result', id: 1, ok: true });
    await cmd;
    link.channels.state.receive(frame(2));
    expect(s.snap().announcement).toBe(null);
    link.channels.state.receive(frame(3, { bandName: '25 m' }));
    expect(s.snap().announcement).toMatchObject({ key: 'changed', field: 'bandName', value: '25 m' });
    const second = s.session.command('right');
    link.channels.ctl.receive({ t: 'result', id: 2, ok: true });
    await second;
    link.channels.state.receive(frame(4, { frequencyHz: 9585000 }));
    // an encoder step is a hidden 'changed' (the stepper shows it), never the toast of a Tune
    expect(s.snap().announcement).toMatchObject({ key: 'changed', field: 'frequencyHz', value: 9585000, mode: expect.anything() });
  });

  it('does not announce an encoder step that the radio never reports', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.channels.state.receive(frame(1));
    const step = s.session.command('left');
    link.channels.ctl.receive({ t: 'result', id: 1, ok: true });
    await step;
    vi.advanceTimersByTime(ANNOUNCE_WAIT_MS);
    link.channels.state.receive(frame(2, { frequencyHz: 9575000 }));
    expect(s.snap().announcement).toBe(null);
  });

  it('re-joins on its own when the link dies, keeping the keep-alive playing', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.pc.setState('failed');
    expect(s.snap().phase).toBe('reconnecting');
    expect(link.pc.closed).toBe(true);
    expect(s.keepAlive.paused).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(s.join).toHaveBeenCalledTimes(2);
    expect(s.join.mock.calls[1][0].password).toBe(PASSWORD);
    await s.connect();
    expect(s.snap()).toMatchObject({ phase: 'listening', attempt: 0 });
  });

  it('ends when the host stops, or disconnects this guest', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.channels.ctl.receive({ t: 'notice', kind: 'stopping' });
    expect(s.snap().phase).toBe('stopped');
    expect(link.pc.closed).toBe(true);
    expect(s.nav.mediaSession.playbackState).toBe('none');
    const k = setup();
    k.session.connect(PASSWORD);
    const kicked = await k.connect();
    kicked.channels.ctl.receive({ t: 'notice', kind: 'kicked' });
    expect(k.snap().phase).toBe('kicked');
    k.session.retry();
    expect(k.join).toHaveBeenCalledTimes(2);
  });

  it('releases the lease and closes everything on Disconnect', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.channels.ctl.receive({ t: 'lease', holder: 'me00000001' });
    const sent = link.channels.ctl.sent;
    s.session.disconnect();
    expect(sent.at(-1)).toEqual({ t: 'release' });
    expect(link.pc.closed).toBe(true);
    expect(s.snap().phase).toBe('password');
    expect(s.audio.srcObject).toBe(null);
  });

  it('restarts ICE over the ctl channel when the host asks', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.pc.iceGatheringState = 'complete';
    link.channels.ctl.receive({ t: 'notice', kind: 'iceRestart' });
    await flush();
    expect(link.channels.ctl.sent.some(m => m.t === 'reoffer')).toBe(false);
    // The restart gathers again (a 'complete' before the switch is not trusted).
    link.pc.setGathering('gathering');
    link.pc.setGathering('complete');
    await flush();
    const reoffer = link.channels.ctl.sent.at(-1);
    expect(reoffer.t).toBe('reoffer');
    expect(verifySdpMac(link.keys.guestKey, MAC_LABEL_REOFFER, link.transcript, reoffer.sdp, reoffer.mac)).toBe(true);
    const sdp = 'v=0\r\no=host 3\r\n';
    link.channels.ctl.receive({ t: 'reanswer', sdp, mac: sdpMac(link.keys.hostKey, MAC_LABEL_REANSWER, link.transcript, sdp) });
    await flush();
    expect(link.pc.remoteDescription).toEqual({ type: 'answer', sdp });
    expect(s.snap().phase).toBe('listening');
  });

  it('re-joins before its own TURN credentials expire, only if it relays through them', async () => {
    vi.useFakeTimers({ now: 0 });
    const statsFor = local => new Map([
      ['T', { id: 'T', type: 'transport', selectedCandidatePairId: 'P' }],
      ['P', { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.1 }],
      ['L', { id: 'L', type: 'local-candidate', candidateType: local }],
      ['R', { id: 'R', type: 'remote-candidate', candidateType: 'srflx' }],
    ]);
    const run = async local => {
      const s = setup();
      s.session.connect(PASSWORD);
      const link = makeLink({ ownTurn: { expiresAt: OWN_TURN_MARGIN_MS + 60000 } });
      link.pc.stats = statsFor(local);
      await s.connect(link);
      await vi.advanceTimersByTimeAsync(60000);
      return s;
    };
    const relayed = await run('relay');
    expect(relayed.snap().stats.path).toBe('relay');
    expect(relayed.snap().phase).toBe('reconnecting');
    const direct = await run('prflx');
    expect(direct.snap().phase).toBe('listening');
  });

  it('renews a path that switched to the guest’s own relay later on', async () => {
    vi.useFakeTimers({ now: 0 });
    const statsFor = local => new Map([
      ['T', { id: 'T', type: 'transport', selectedCandidatePairId: 'P' }],
      ['P', { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.1 }],
      ['L', { id: 'L', type: 'local-candidate', candidateType: local }],
      ['R', { id: 'R', type: 'remote-candidate', candidateType: 'srflx' }],
    ]);
    const s = setup();
    s.session.connect(PASSWORD);
    const link = makeLink({ ownTurn: { expiresAt: OWN_TURN_MARGIN_MS + 60000 } });
    link.pc.stats = statsFor('prflx');
    await s.connect(link);
    await vi.advanceTimersByTimeAsync(60000); // the timer fires on a direct path: nothing
    expect(s.snap().phase).toBe('listening');
    link.pc.stats = statsFor('relay'); // the path moves to the own relay afterwards
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.snap().phase).toBe('reconnecting');
    // Well before the margin, a relay is left alone.
    const early = setup();
    early.session.connect(PASSWORD);
    const other = makeLink({ ownTurn: { expiresAt: OWN_TURN_MARGIN_MS + 600000 } });
    other.pc.stats = statsFor('relay');
    await early.connect(other);
    await vi.advanceTimersByTimeAsync(10000);
    expect(early.snap().phase).toBe('listening');
  });

  it('shows playback stopped while reconnecting and playing again on the new stream', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    expect(s.snap().playback.playing).toBe(true);
    link.pc.setState('failed');
    expect(s.snap().phase).toBe('reconnecting');
    expect(s.snap().playback).toMatchObject({ playing: false, needsTap: false });
    await vi.advanceTimersByTimeAsync(0);
    await s.connect();
    expect(s.snap().playback.playing).toBe(true);
  });

  it('ignores command names that only exist on Object.prototype', async () => {
    expect(Object.hasOwn(COMMAND_FIELDS, 'constructor')).toBe(false);
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    for (const name of ['constructor', '__proto__']) {
      const done = s.session.command(name);
      const sent = link.channels.ctl.sent.at(-1);
      link.channels.ctl.receive({ t: 'result', id: sent.id, ok: true });
      await done;
      link.channels.ctl.receive(frame(10 + name.length, { frequencyHz: 9590000 }));
      await flush();
      expect(s.snap().announcement).toBe(null);
    }
  });

  it('settles an intent as refused when its frame is over the 16 KB ctl cap', async () => {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    const before = link.channels.ctl.sent.length;
    expect(await s.session.command('x'.repeat(17000))).toEqual({ ok: false, reason: 'disconnected' });
    expect(link.channels.ctl.sent.length).toBe(before);
    expect(s.snap().refusal).toMatchObject({ group: 'steps' });
  });

  it('builds a fresh listener model per join: a state frame with a low seq is applied after a re-join', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const first = await s.connect();
    first.channels.state.receive(frame(50));
    expect(s.snap().listener.seq).toBe(50);
    first.pc.setState('failed');
    await vi.advanceTimersByTimeAsync(0);
    const second = await s.connect();
    expect(s.snap().listener.seq).toBe(-1);
    second.channels.state.receive(frame(1, { frequencyHz: 7200000 }));
    expect(s.snap().listener.state.frequencyHz).toBe(7200000);
  });

  it('re-joins straight away when the adopted link is already dead, leaving no watcher behind', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = makeLink();
    link.channels.ctl.close();
    s.calls[0].resolve(link);
    await vi.advanceTimersByTimeAsync(0);
    expect(link.pc.closed).toBe(true);
    expect(s.snap().phase).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.join).toHaveBeenCalledTimes(2);
    // A late failure of the dropped link must not start another re-join.
    link.pc.setState('failed');
    await vi.advanceTimersByTimeAsync(10000);
    expect(s.join).toHaveBeenCalledTimes(2);
    expect(s.snap().phase).toBe('reconnecting');
  });

  it('stops cleanly when `stopping` is replayed from the hand-over buffer', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = makeLink({ early: { ctl: [JSON.stringify({ t: 'notice', kind: 'stopping' })], state: [] } });
    s.calls[0].resolve(link);
    await flush();
    expect(s.snap().phase).toBe('stopped');
    expect(link.pc.closed).toBe(true);
    // No stats interval or watcher was installed on the dropped link.
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ['disconnect()', (s, link) => s.session.disconnect()],
    ['a kicked notice', (s, link) => link.channels.ctl.receive({ t: 'notice', kind: 'kicked' })],
    ['a stopping notice', (s, link) => link.channels.ctl.receive({ t: 'notice', kind: 'stopping' })],
  ])('never re-joins silently after the session ended by %s', async (_name, end) => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    // Closing our own link must not look like a loss: unwatch() runs before pc.close().
    const phases = [];
    s.session.subscribe(() => phases.push(s.snap().phase));
    end(s, link);
    await vi.advanceTimersByTimeAsync(20000);
    expect(phases).not.toContain('reconnecting');
    expect(s.join).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves no retry timer behind when the session ends mid-backoff', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    s.calls[0].reject(new JoinError('dropped'));
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);
    s.session.disconnect();
    await vi.advanceTimersByTimeAsync(20000);
    expect(s.join).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a stopping notice', (s, link) => link.channels.ctl.receive({ t: 'notice', kind: 'stopping' })],
    ['a kicked notice', (s, link) => link.channels.ctl.receive({ t: 'notice', kind: 'kicked' })],
    ['disconnect()', (s, link) => s.session.disconnect()],
  ])('releases the wake lock and clears keepScreenOn when the session ends by %s', async (_name, end) => {
    const s = setup();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const join = vi.fn(opts => new Promise((resolve, reject) => { s.calls.push({ opts, resolve, reject }); }));
    const session = createGuestSession({ roomId: ROOM, deps: { join, win: new EventTarget(), nav: s.nav, doc, MediaMetadataImpl: FakeMetadata } });
    session.bindMedia({ audio: fakeAudio(), keepAlive: fakeAudio() });
    session.connect(PASSWORD);
    const link = await s.connect();
    await session.setKeepScreenOn(true);
    expect(session.getSnapshot().keepScreenOn).toBe(true);
    const sentinel = s.nav.wakeLock.held;
    let released = false;
    sentinel.addEventListener('release', () => { released = true; });
    end({ session }, link);
    await flush();
    expect(released).toBe(true);
    expect(session.getSnapshot().keepScreenOn).toBe(false);
    const requests = s.nav.wakeLock.requests;
    doc.dispatchEvent(new Event('visibilitychange'));
    await flush();
    expect(s.nav.wakeLock.requests).toBe(requests);
  });

  it('shows keepScreenOn only once the browser granted the lock', async () => {
    const s = setup();
    s.nav.wakeLock.request = async () => { throw new Error('NotAllowedError'); };
    s.session.connect(PASSWORD);
    await s.connect();
    expect(await s.session.setKeepScreenOn(true)).toBe(false);
    expect(s.snap().keepScreenOn).toBe(false);
    // Asked, then withdrawn before the grant arrived.
    const t = setup();
    let grant;
    t.nav.wakeLock.request = () => new Promise(resolve => { grant = () => { const sentinel = new EventTarget(); sentinel.release = async () => {}; resolve(sentinel); }; });
    t.session.connect(PASSWORD);
    await t.connect();
    const on = t.session.setKeepScreenOn(true);
    expect(t.snap().keepScreenOn).toBe(false);
    const off = t.session.setKeepScreenOn(false);
    grant();
    await Promise.all([on, off]);
    expect(t.snap().keepScreenOn).toBe(false);
  });

  it('keeps the wake lock through a re-join', async () => {
    vi.useFakeTimers();
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    await s.session.setKeepScreenOn(true);
    link.pc.setState('failed');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.snap().keepScreenOn).toBe(true);
  });

  async function restartSetup() {
    const s = setup();
    s.session.connect(PASSWORD);
    const link = await s.connect();
    link.pc.iceGatheringState = 'complete';
    const reoffers = () => link.channels.ctl.sent.filter(m => m.t === 'reoffer').length;
    return { s, link, reoffers };
  }

  it('answers a second iceRestart while the first is pending with no second re-offer', async () => {
    const { link, reoffers } = await restartSetup();
    link.channels.ctl.receive({ t: 'notice', kind: 'iceRestart' });
    await flush();
    link.pc.setGathering('gathering');
    link.pc.setGathering('complete');
    await flush();
    expect(reoffers()).toBe(1);
    link.channels.ctl.receive({ t: 'notice', kind: 'iceRestart' });
    await flush();
    link.pc.setGathering('gathering');
    link.pc.setGathering('complete');
    await flush();
    expect(reoffers()).toBe(1);
  });

  it('settles a pending restart at once when its link is dropped, and a new link can restart', async () => {
    vi.useFakeTimers();
    const { s, link, reoffers } = await restartSetup();
    link.channels.ctl.receive({ t: 'notice', kind: 'iceRestart' });
    await vi.advanceTimersByTimeAsync(0);
    link.pc.setGathering('gathering');
    link.pc.setGathering('complete');
    await vi.advanceTimersByTimeAsync(0);
    expect(reoffers()).toBe(1);
    link.pc.setState('failed');
    await vi.advanceTimersByTimeAsync(0);
    expect(s.join).toHaveBeenCalledTimes(2);
    // The 15 s re-answer timer went with the drop (pendingReanswer resolved null).
    expect(vi.getTimerCount()).toBe(0);
    const second = await s.connect();
    second.pc.iceGatheringState = 'complete';
    second.channels.ctl.receive({ t: 'notice', kind: 'iceRestart' });
    await vi.advanceTimersByTimeAsync(0);
    second.pc.setGathering('gathering');
    second.pc.setGathering('complete');
    await vi.advanceTimersByTimeAsync(0);
    expect(second.channels.ctl.sent.filter(m => m.t === 'reoffer').length).toBe(1);
  });

  it('does not show playing when play() resolves after the session ended', async () => {
    const audio = fakeAudio();
    const resolvers = [];
    audio.play = () => { audio.plays += 1; return new Promise(resolve => { resolvers.push(resolve); }); };
    const s = setup({ audio });
    s.session.connect(PASSWORD);
    s.calls[0].opts.onTrack({ id: 'remote' });
    s.session.cancel();
    resolvers.forEach(resolve => resolve());
    await flush();
    expect(s.snap().playback.playing).toBe(false);
  });

  it('gives subscribers no new snapshot when nothing changed', async () => {
    const s = setup();
    const listener = vi.fn();
    s.session.subscribe(listener);
    s.session.setVolume(0.4);
    const first = s.snap();
    expect(listener).toHaveBeenCalledTimes(1);
    s.session.setVolume(0.4);
    s.session.pause();
    await s.session.setKeepScreenOn(false);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(s.snap()).toBe(first);
  });

  it('applies the local volume to the element', async () => {
    const s = setup();
    expect(s.snap().playback.volumeSupported).toBe(true);
    s.session.setVolume(0.4);
    expect(s.audio.volume).toBe(0.4);
    const fixed = setup({ audio: fakeAudio({ fixedVolume: true }) });
    expect(fixed.snap().playback.volumeSupported).toBe(false);
  });
});
