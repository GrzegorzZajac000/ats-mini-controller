// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createVolumeGuard } from '@/bridge/host/volumeGuard';
import { createHostController, GUEST_CAPTURE_DELAY_MS, SLOTS_COALESCE_MS, SLOTS_FORCED_FLOOR_MS, SLOTS_REPLY_MS, SLOTS_REREAD_MS, VOLUME_REFUSED_TOAST_MS } from '@/features/bridge/hostController';

const PW = 'k7m2q9xd4tpew8hn';
let serial;
let bus;
let sessions;
let published;
let notices;
let deps;
let clock;
let ctl;
let source;
let guardOpts;

const track = id => {
  const t = { id, readyState: 'live', enabled: true, listeners: {}, stopped: false, addEventListener(n, f) { t.listeners[n] = f; }, stop() { t.stopped = true; }, end() { t.readyState = 'ended'; t.listeners.ended?.(); } };
  return t;
};

function fakeSession(opts) {
  const s = {
    opts, startResult: { ok: true },
    // Like the real session: Stop ends with one session-level `stopped` event, no guestLeft per guest.
    start: vi.fn(async () => s.startResult), stop: vi.fn(async () => { opts.onEvent?.({ type: 'stopped' }); }),
    statusFrame: vi.fn(), radioLost: vi.fn(), radioBack: vi.fn(), audioLost: vi.fn(), slotsChanged: vi.fn(),
    replaceTrack: vi.fn(async () => {}), takeControlBack: vi.fn(() => 'g1'), kick: vi.fn(), notifyStopping: vi.fn(),
    control: opts.control,
    snapshot: () => ({ phase: 'sharing', guests: [], control: s.control, audioLost: false }),
  };
  // Like the real session: the new control reaches the controller through onChange.
  s.setControl = vi.fn(on => { s.control = Boolean(on); opts.onChange?.(s.snapshot()); });
  sessions.push(s);
  return s;
}

beforeEach(() => {
  sessions = [];
  published = [];
  notices = [];
  clock = 0;
  serial = { connected: true, lockVolume: vi.fn(() => ({ key: 1 })), unlockVolume: vi.fn(() => true), sendCommand: vi.fn() };
  bus = { emit: vi.fn() };
  source = track('source');
  source.clone = vi.fn(() => track(`clone${source.clone.mock.calls.length}`));
  deps = {
    tuneToFreqHz: vi.fn(async () => ({ ok: true })), recallSlot: vi.fn(async () => false), memorySlots: [],
    device: { id: 'official', supportsCommand: () => true }, versionLabel: '2.42', locale: 'pl',
    audioStreamRef: { current: { getAudioTracks: () => [source] } },
    notify: (kind, values, tone) => notices.push([kind, values, tone].filter(v => v !== undefined)),
  };
  ctl = make();
});

function make(extra = {}) {
  const c = createHostController({
    ...extra,
    serial, bus, createSession: fakeSession, createGuard: o => { guardOpts = o; return createVolumeGuard(o); },
    newRoom: () => 'Usxh8pRpCcE4iSik0cXOTw', newToken: () => 'T'.repeat(43),
    origin: () => 'https://atsminiradio.com', now: () => clock, publish: s => published.push(s), MediaStreamImpl: class { constructor(tracks) { this.tracks = tracks; } },
  });
  c.bind(deps);
  return c;
}

// The radio applies the bridge's presses and reports them in its next status
// frame. The ramp looks for that frame only once the command queue wrote
// every press, so the frame repeats (as the radio's 500 ms frames do) until
// the ramp took it.
const radioReports = (status, done) => vi.waitFor(() => { ctl.statusFrame(status); done(); });

async function rampFrom(volume) {
  ctl.statusFrame({ frequencyHz: 9_580_000, volume });
  const started = ctl.start({ password: PW, control: false });
  if (volume !== 47) {
    await vi.waitFor(() => expect(serial.sendCommand).toHaveBeenCalled());
    await radioReports({ frequencyHz: 9_580_000, volume: 47 }, () => expect(ctl.getSnapshot().steps.volume).not.toBe('busy'));
  }
  await started;
}

describe('host controller: starting', () => {
  it('ramps to 47 with the lock key, opens the room with a cloned track, then shows the link', async () => {
    await rampFrom(35);
    expect(serial.lockVolume).toHaveBeenCalledWith(47);
    expect(serial.sendCommand).toHaveBeenCalledTimes(12);
    expect(serial.sendCommand).toHaveBeenCalledWith('volumeUp', { volumeKey: { key: 1 } });
    const s = sessions[0];
    expect(s.opts).toMatchObject({ roomId: 'Usxh8pRpCcE4iSik0cXOTw', password: PW, control: false, origin: 'https://atsminiradio.com' });
    expect(s.opts.track.id).toBe('clone1');
    expect(s.opts.stream.tracks).toEqual([s.opts.track]);
    const v = ctl.getSnapshot();
    expect(v).toMatchObject({ stage: 'active', link: 'https://atsminiradio.com/pl/remote#Usxh8pRpCcE4iSik0cXOTw', password: PW, steps: { volume: 'done', session: 'done', link: 'done' } });
    expect(published.at(-1)).toEqual({ active: true, guests: 0, panelOpen: false, busy: false, audioLost: false, signalingLost: false, tabMuted: false });
  });

  it('refuses a password the policy refuses', async () => {
    await ctl.start({ password: 'short', control: false });
    expect(ctl.getSnapshot().stage).toBe('setup');
    expect(serial.lockVolume).not.toHaveBeenCalled();
  });

  it('a ramp without status frames ends in an error and gives the volume back', async () => {
    vi.useFakeTimers();
    ctl = make();
    const started = ctl.start({ password: PW, control: false });
    await vi.advanceTimersByTimeAsync(5000);
    await started;
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'error', error: 'volume' });
    expect(serial.unlockVolume).toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('no live audio input, or no server, ends in an error and releases everything', async () => {
    deps.audioStreamRef.current = null;
    await rampFrom(47);
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'error', error: 'audio' });
    deps.audioStreamRef.current = { getAudioTracks: () => [source] };
    ctl.closeDialog();
    expect(ctl.getSnapshot().stage).toBe('setup');
    const make = fakeSession;
    ctl = createHostController({ serial, bus, createSession: o => { const s = make(o); s.startResult = { ok: false, reason: 'failed' }; return s; }, newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: () => {}, MediaStreamImpl: Array });
    ctl.bind(deps);
    await rampFrom(47);
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'error', error: 'server' });
    expect(sessions.at(-1).stop).toHaveBeenCalled();
    expect(source.clone).toHaveBeenCalledTimes(1);
    expect(sessions.at(-1).opts.track.stopped).toBe(true);
  });

  it('a session that throws while starting ends in the error stage, never on “starting” with the volume locked', async () => {
    for (const createSession of [
      o => Object.assign(fakeSession(o), { start: vi.fn(async () => { throw new Error('socket'); }) }),
      () => { throw new Error('no WebSocket'); },
    ]) {
      serial.unlockVolume.mockClear();
      ctl = createHostController({ serial, bus, createSession, newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: () => {}, MediaStreamImpl: Array });
      ctl.bind(deps);
      await rampFrom(47);
      expect(ctl.getSnapshot()).toMatchObject({ stage: 'error', error: 'server', steps: { volume: 'done', session: 'failed', link: 'todo' } });
      expect(serial.unlockVolume).toHaveBeenCalledWith({ key: 1 });
    }
    expect(sessions.at(-1).stop).toHaveBeenCalled();
    expect(sessions.at(-1).opts.track.stopped).toBe(true);
  });

  it('busy is published while starting and the volume is unlocked after a rejected start', async () => {
    ctl = createHostController({ serial, bus, createSession: o => Object.assign(fakeSession(o), { start: vi.fn(async () => { throw new Error('x'); }) }), newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: s => published.push(s), MediaStreamImpl: Array });
    ctl.bind(deps);
    ctl.statusFrame({ volume: 47 });
    await ctl.start({ password: PW, control: false });
    expect(published.some(p => p.busy)).toBe(true);
    expect(published.at(-1).busy).toBe(false);
    expect(serial.unlockVolume).toHaveBeenCalledWith({ key: 1 });
  });

  it('Cancel while ramping stops and unlocks', async () => {
    ctl.statusFrame({ volume: 10 });
    const started = ctl.start({ password: PW, control: false });
    await vi.waitFor(() => expect(serial.sendCommand).toHaveBeenCalled());
    ctl.cancel();
    ctl.statusFrame({ volume: 47 });
    await started;
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'setup', steps: { volume: 'todo' } });
    expect(serial.unlockVolume).toHaveBeenCalledWith({ key: 1 });
    expect(sessions).toHaveLength(0);
  });
});

describe('host controller: a session that is no longer current', () => {
  it('a failed start’s session reporting late cannot overwrite the view', async () => {
    const make = fakeSession;
    ctl = createHostController({ serial, bus, createSession: o => { const s = make(o); s.startResult = { ok: false, reason: 'failed' }; return s; }, newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: s => published.push(s), MediaStreamImpl: Array });
    ctl.bind(deps);
    await rampFrom(47);
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'error', session: null, control: false });
    // The stop() settles later and reports its last snapshot.
    sessions.at(-1).opts.onChange({ phase: 'stopped', guests: [{ guestId: 'g', label: 1 }], audioLost: true, control: true });
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'error', session: null, control: false });
    expect(published.at(-1).audioLost).toBe(false);
  });

  it('Cancel while the room is being claimed: that session’s late snapshot is ignored too', async () => {
    let finish;
    ctl = createHostController({ serial, bus, createSession: o => Object.assign(fakeSession(o), { start: vi.fn(() => new Promise(resolve => { finish = resolve; })) }), newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: () => {}, MediaStreamImpl: Array });
    ctl.bind(deps);
    ctl.statusFrame({ volume: 47 });
    const started = ctl.start({ password: PW, control: false });
    await vi.waitFor(() => expect(sessions).toHaveLength(1));
    ctl.cancel();
    sessions[0].opts.onChange({ phase: 'stopped', guests: [], audioLost: false, control: true });
    finish({ ok: true });
    await started;
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'setup', session: null, control: false });
  });
});

describe('host controller: events from an ended share', () => {
  it('a late event from the previous session cannot end, or speak for, the next share', async () => {
    await rampFrom(47);
    const old = sessions[0];
    await ctl.stop();
    notices.length = 0;
    await rampFrom(47);
    expect(sessions).toHaveLength(2);
    expect(ctl.getSnapshot().stage).toBe('active');

    old.opts.onEvent({ type: 'expired' });
    old.opts.onEvent({ type: 'signalingLost' });
    old.opts.onEvent({ type: 'guestJoined', label: 1 });
    old.opts.onEvent({ type: 'deploy' });
    await Promise.resolve();
    expect(ctl.getSnapshot().stage).toBe('active');
    expect(sessions[1].stop).not.toHaveBeenCalled();
    expect(published.at(-1)).toMatchObject({ active: true, signalingLost: false });
    expect(notices).toEqual([]);

    // The current session's own events still count.
    sessions[1].opts.onEvent({ type: 'guestJoined', label: 1 });
    expect(notices).toEqual([['joined', { n: 1 }]]);
  });
});

describe('host controller: the radio lost while starting', () => {
  it('a radio gone between the ramp and "active" is reported once sharing is on', async () => {
    ctl = createHostController({
      serial, bus, newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: () => {}, MediaStreamImpl: Array,
      createSession: o => Object.assign(fakeSession(o), {
        // The radio unplugs while the room is being claimed.
        start: vi.fn(async () => { serial.connected = false; ctl.connectionChanged(false); return { ok: true }; }),
      }),
    });
    ctl.bind(deps);
    ctl.statusFrame({ volume: 47, frequencyHz: 1 });
    await ctl.start({ password: PW, control: false });
    const s = sessions.at(-1);
    expect(ctl.getSnapshot().stage).toBe('active');
    expect(s.radioLost).toHaveBeenCalledTimes(1);
    expect(notices.filter(n => n[0] === 'radioLost')).toEqual([['radioLost', 'warning']]);
    // No stale frame from before the loss goes to guests.
    expect(s.statusFrame).not.toHaveBeenCalled();
  });

  it('a radio still there: nothing is said, and the last frame goes out', async () => {
    await rampFrom(47);
    expect(sessions[0].radioLost).not.toHaveBeenCalled();
    expect(sessions[0].statusFrame).toHaveBeenCalledWith(expect.objectContaining({ volume: 47 }));
  });
});

describe('host controller: the capture after guest presses', () => {
  let timers;
  const captures = () => bus.emit.mock.calls.filter(([name]) => name === 'autoScreenshotRequest').length;
  const advance = ms => {
    timers.now += ms;
    for (const t of [...timers.list]) if (t.at <= timers.now) { timers.list.splice(timers.list.indexOf(t), 1); t.fn(); }
  };
  beforeEach(async () => {
    timers = { now: 0, list: [] };
    ctl = make({
      setTimer: (fn, ms) => { const t = { fn, at: timers.now + ms }; timers.list.push(t); return t; },
      clearTimer: t => { const i = timers.list.indexOf(t); if (i >= 0) timers.list.splice(i, 1); },
    });
    await rampFrom(47);
  });

  it('a burst of presses asks for ONE capture, 700 ms after the last one', async () => {
    const { executor } = sessions[0].opts;
    for (let i = 0; i < 5; i++) { await executor.command('right'); advance(300); }
    expect(captures()).toBe(0);
    advance(GUEST_CAPTURE_DELAY_MS - 300 - 1);
    expect(captures()).toBe(0);
    advance(1);
    expect(captures()).toBe(1);
    advance(5000);
    expect(captures()).toBe(1);
  });

  it('the Monster recall goes through the same wait', async () => {
    const { executor } = sessions[0].opts;
    deps.recallSlot.mockResolvedValueOnce(true);
    await executor.recall({ slotNumber: 3, frequency: 9_580_000, mode: 'AM' });
    expect(captures()).toBe(0);
    advance(GUEST_CAPTURE_DELAY_MS);
    expect(captures()).toBe(1);
  });

  it('a tune takes no extra capture here (useTuning asks for its own)', async () => {
    await sessions[0].opts.executor.tune(9_580_000, 'AM');
    advance(5000);
    expect(captures()).toBe(0);
  });

  it('a tune within the wait cancels the pending capture while it runs, and takes its own', async () => {
    const { executor } = sessions[0].opts;
    await executor.command('nextBand');
    advance(300);
    let finish;
    deps.tuneToFreqHz.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const tuning = executor.tune(9_580_000, 'AM');
    advance(GUEST_CAPTURE_DELAY_MS * 3);
    expect(captures()).toBe(0); // nothing fires mid-tune
    finish({ ok: true }); // useTuning asked for its own capture on success
    await tuning;
    advance(5000);
    expect(captures()).toBe(0);
  });

  it('a refused tune puts the pending capture back, and it fires once', async () => {
    const { executor } = sessions[0].opts;
    await executor.command('nextBand');
    advance(300);
    deps.tuneToFreqHz.mockResolvedValueOnce({ ok: false, reason: 'busy' });
    await executor.tune(9_580_000, 'AM');
    expect(captures()).toBe(0);
    advance(GUEST_CAPTURE_DELAY_MS - 1);
    expect(captures()).toBe(0);
    advance(1);
    expect(captures()).toBe(1);
    advance(5000);
    expect(captures()).toBe(1);
  });

  it('a tune that ends in an error puts it back too; a tune with no pending capture schedules none', async () => {
    const { executor } = sessions[0].opts;
    deps.tuneToFreqHz.mockResolvedValueOnce({ ok: false, reason: 'busy' });
    await executor.tune(9_580_000, 'AM');
    advance(5000);
    expect(captures()).toBe(0);
    await executor.command('nextBand');
    deps.tuneToFreqHz.mockResolvedValueOnce({ ok: false, reason: 'error', error: 'boom' });
    await executor.tune(9_580_000, 'AM');
    advance(GUEST_CAPTURE_DELAY_MS);
    expect(captures()).toBe(1);
  });

  it('a tune that rejects puts the pending capture back, once', async () => {
    const { executor } = sessions[0].opts;
    await executor.command('nextBand');
    advance(300);
    deps.tuneToFreqHz.mockRejectedValueOnce(new Error('boom'));
    await expect(executor.tune(9_580_000, 'AM')).rejects.toThrow('boom');
    advance(GUEST_CAPTURE_DELAY_MS);
    expect(captures()).toBe(1);
    advance(5000);
    expect(captures()).toBe(1);
  });

  it('a radio lost during the tune: the capture is not put back', async () => {
    const { executor } = sessions[0].opts;
    await executor.command('nextBand');
    deps.tuneToFreqHz.mockImplementationOnce(async () => { serial.connected = false; ctl.connectionChanged(false); return { ok: false, reason: 'busy' }; });
    await executor.tune(9_580_000, 'AM');
    advance(5000);
    expect(captures()).toBe(0);
  });

  it('Stop cancels the pending capture', async () => {
    await sessions[0].opts.executor.command('right');
    await ctl.stop();
    advance(5000);
    expect(captures()).toBe(0);
  });

  it('a lost radio cancels it', async () => {
    await sessions[0].opts.executor.command('right');
    serial.connected = false;
    ctl.connectionChanged(false);
    advance(5000);
    expect(captures()).toBe(0);
  });
});

describe('host controller: sharing', () => {
  beforeEach(async () => { await rampFrom(30); });

  it('runs guest intents through the controller’s own paths, quietly', async () => {
    const { executor } = sessions[0].opts;
    await executor.tune(9_580_000, 'AM');
    expect(deps.tuneToFreqHz).toHaveBeenCalledWith(9_580_000, 'AM', { notify: false });
    expect(await executor.command('nextBand')).toEqual({ ok: true });
    expect(bus.emit).toHaveBeenCalledWith('command', { command: 'nextBand', screenshot: false });
    const slot = { slotNumber: 3, frequency: 9_580_000, mode: 'AM' };
    await executor.recall(slot);
    expect(deps.tuneToFreqHz).toHaveBeenLastCalledWith(9_580_000, 'AM', { notify: false });
    deps.recallSlot.mockResolvedValueOnce(true);
    expect(await executor.recall(slot)).toEqual({ ok: true });
    serial.connected = false;
    expect(await executor.command('nextBand')).toEqual({ ok: false, reason: 'not-ready' });
  });

  it('describes the radio to guests from the bound context', async () => {
    const { radio } = sessions[0].opts;
    expect(radio.firmware()).toBe('2.42');
    expect(radio.commands()).toContain('nextBand');
    expect(radio.bands.some(b => b.name === 'VHF')).toBe(true);
    ctl.bind({ ...deps, memorySlots: [{ slotNumber: 1 }] });
    await vi.waitFor(() => expect(sessions[0].slotsChanged).toHaveBeenCalledWith([{ slotNumber: 1 }]));
  });

  it('forwards frames, and restores 47 before telling guests the radio is back', async () => {
    const s = sessions[0];
    ctl.statusFrame({ volume: 47, frequencyHz: 1 });
    expect(s.statusFrame).toHaveBeenCalledWith({ volume: 47, frequencyHz: 1 });
    ctl.connectionChanged(false);
    expect(s.radioLost).toHaveBeenCalled();
    ctl.statusFrame({ frequencyHz: 1 });
    expect(s.radioBack).not.toHaveBeenCalled();
    serial.sendCommand.mockClear();
    ctl.statusFrame({ volume: 40, frequencyHz: 1 });
    await vi.waitFor(() => expect(serial.sendCommand).toHaveBeenCalledTimes(7));
    expect(s.radioBack).not.toHaveBeenCalled();
    await radioReports({ volume: 47, frequencyHz: 1 }, () => expect(s.radioBack).toHaveBeenCalled());
  });

  it('the radio back: guests hear it only at 47, from the ramp or, after a failed one, set by hand', async () => {
    const ramps = [{ ok: true, volume: 47 }, { ok: false, reason: 'stuck', volume: 40 }];
    const guard = { ramp: vi.fn(async () => ramps.shift()), frame: vi.fn(), release: vi.fn() };
    ctl = createHostController({ serial, bus, createSession: fakeSession, createGuard: () => guard, newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: () => {}, MediaStreamImpl: Array });
    ctl.bind(deps);
    await ctl.start({ password: PW, control: false });
    const s = sessions.at(-1);
    ctl.connectionChanged(false);
    ctl.statusFrame({ volume: 40, frequencyHz: 1 });
    await vi.waitFor(() => expect(notices).toContainEqual(['volumeRestoreFailed', 'warning']));
    expect(s.radioBack).not.toHaveBeenCalled();
    ctl.statusFrame({ volume: 41, frequencyHz: 1 });
    expect(s.radioBack).not.toHaveBeenCalled();
    expect(guard.ramp).toHaveBeenCalledTimes(2);
    ctl.statusFrame({ volume: 47, frequencyHz: 1 });
    expect(s.radioBack).toHaveBeenCalledTimes(1);
    expect(s.statusFrame).toHaveBeenLastCalledWith({ volume: 47, frequencyHz: 1 });
    expect(notices.filter(n => n[0] === 'volumeRestoreFailed')).toHaveLength(1);
  });

  it('tells the host once when the radio goes and once when it is back at 47 (ramp ok)', async () => {
    const ramps = [{ ok: true, volume: 47 }, { ok: true, volume: 47 }];
    const guard = { ramp: vi.fn(async () => ramps.shift()), frame: vi.fn(), release: vi.fn() };
    ctl = createHostController({ serial, bus, createSession: fakeSession, createGuard: () => guard, newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: () => {}, MediaStreamImpl: Array });
    ctl.bind(deps);
    await ctl.start({ password: PW, control: false });
    const count = kind => notices.filter(n => n[0] === kind);
    ctl.connectionChanged(false);
    ctl.connectionChanged(false);
    expect(count('radioLost')).toEqual([['radioLost', 'warning']]);
    expect(count('radioBack')).toHaveLength(0);
    ctl.statusFrame({ volume: 40, frequencyHz: 1 });
    await vi.waitFor(() => expect(count('radioBack')).toEqual([['radioBack', 'info']]));
    ctl.statusFrame({ volume: 47, frequencyHz: 1 });
    ctl.statusFrame({ volume: 47, frequencyHz: 1 });
    expect(count('radioBack')).toHaveLength(1);
    // A second outage is announced again.
    ctl.connectionChanged(false);
    expect(count('radioLost')).toHaveLength(2);
  });

  it('a failed restore says volumeRestoreFailed, not radioBack, until 47 is set by hand', async () => {
    const guard = { ramp: vi.fn(async () => ({ ok: false, reason: 'stuck', volume: 40 })), frame: vi.fn(), release: vi.fn() };
    ctl = createHostController({ serial, bus, createSession: fakeSession, createGuard: () => guard, newRoom: () => 'R'.repeat(22), newToken: () => 'T', origin: () => 'https://x', now: () => clock, publish: () => {}, MediaStreamImpl: Array });
    ctl.bind(deps);
    notices.length = 0;
    // the first ramp (start) must succeed
    guard.ramp.mockResolvedValueOnce({ ok: true, volume: 47 });
    await ctl.start({ password: PW, control: false });
    ctl.connectionChanged(false);
    ctl.statusFrame({ volume: 40, frequencyHz: 1 });
    await vi.waitFor(() => expect(notices).toContainEqual(['volumeRestoreFailed', 'warning']));
    expect(notices.filter(n => n[0] === 'radioBack')).toHaveLength(0);
    ctl.statusFrame({ volume: 47, frequencyHz: 1 });
    expect(notices.filter(n => n[0] === 'radioBack')).toEqual([['radioBack', 'info']]);
    ctl.statusFrame({ volume: 47, frequencyHz: 1 });
    expect(notices.filter(n => n[0] === 'radioBack')).toHaveLength(1);
  });

  it('says once that the volume could not be restored, and again only after it was back', () => {
    guardOpts.onRestored({ ok: false, reason: 'stuck', volume: 50 });
    guardOpts.onRestored({ ok: false, reason: 'noFrames', volume: 50 });
    expect(notices.filter(n => n[0] === 'volumeRestoreFailed')).toEqual([['volumeRestoreFailed', 'warning']]);
    guardOpts.onRestored({ ok: true, volume: 47 });
    expect(notices.at(-1)).toEqual(['volumeRestored']);
    guardOpts.onRestored({ ok: false, reason: 'stuck', volume: 50 });
    expect(notices.filter(n => n[0] === 'volumeRestoreFailed')).toHaveLength(2);
  });

  it('a lost sound card comes back through a new clone and replaceTrack', async () => {
    const s = sessions[0];
    s.opts.track.end();
    expect(s.audioLost).toHaveBeenCalled();
    s.snapshot = () => ({ guests: [], audioLost: true });
    s.opts.onChange({ guests: [], audioLost: true, control: false });
    ctl.audioChanged();
    expect(s.replaceTrack).toHaveBeenCalledWith(expect.objectContaining({ id: 'clone2' }));
  });

  it('says the audio input works again once replaceTrack succeeded (and only then), and stops the old clone', async () => {
    const s = sessions[0];
    const first = s.opts.track;
    first.end();
    s.opts.onChange({ guests: [], audioLost: true, control: false });
    let release;
    s.replaceTrack = vi.fn(() => new Promise(resolve => { release = resolve; }));
    ctl.audioChanged();
    await Promise.resolve();
    expect(notices.filter(n => n[0] === 'audioBack')).toHaveLength(0);
    release();
    await vi.waitFor(() => expect(notices).toContainEqual(['audioBack']));
    expect(first.stopped).toBe(true);
  });

  it('a replaceTrack that fails is reported, never an unhandled rejection, and says nothing is back', async () => {
    const reportError = vi.fn();
    vi.stubGlobal('reportError', reportError);
    const s = sessions[0];
    s.opts.track.end();
    s.opts.onChange({ guests: [], audioLost: true, control: false });
    s.replaceTrack = vi.fn(async () => { throw new Error('sender gone'); });
    ctl.audioChanged();
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: 'sender gone' })));
    expect(notices.filter(n => n[0] === 'audioBack')).toHaveLength(0);
  });

  it('a replaceTrack that fails stops the new clone: the microphone is not left captured', async () => {
    vi.stubGlobal('reportError', vi.fn());
    const s = sessions[0];
    const first = s.opts.track;
    first.end();
    s.opts.onChange({ guests: [], audioLost: true, control: false });
    s.replaceTrack = vi.fn(async () => { throw new Error('sender gone'); });
    ctl.audioChanged();
    const failed = s.replaceTrack.mock.calls[0][0];
    await vi.waitFor(() => expect(failed.stopped).toBe(true));
    expect(s.audioLost).toHaveBeenCalledTimes(1); // stopping it is no second "audio lost"
    // The next pick still works, and Stop stops what is in use then.
    s.replaceTrack = vi.fn(async () => {});
    ctl.audioChanged();
    const next = s.replaceTrack.mock.calls[0][0];
    expect(next).not.toBe(failed);
    await vi.waitFor(() => expect(notices).toContainEqual(['audioBack']));
    expect(first.stopped).toBe(true);
    expect(next.stopped).toBe(false);
    await ctl.stop();
    expect(next.stopped).toBe(true);
  });

  it('a room expiring whose end throws is reported, never an unhandled rejection', async () => {
    const reportError = vi.fn();
    vi.stubGlobal('reportError', reportError);
    const s = sessions[0];
    s.stop = vi.fn(async () => { throw new Error('close failed'); });
    s.opts.onEvent({ type: 'expired' });
    await vi.waitFor(() => expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ message: 'close failed' })));
  });

  it('turns session events into notices', () => {
    const { onEvent } = sessions[0].opts;
    onEvent({ type: 'guestJoined', label: 2 });
    onEvent({ type: 'guestLeft', label: 2, reason: 'kicked' });
    onEvent({ type: 'guestLeft', label: 3, reason: 'failed' });
    onEvent({ type: 'deploy' });
    onEvent({ type: 'signalingLost' });
    onEvent({ type: 'audioLost' });
    // The session-level `stopped` (one per Stop): the controller announces the end itself.
    onEvent({ type: 'stopped' });
    expect(notices).toEqual([['joined', { n: 2 }], ['kicked', { n: 2 }], ['left', { n: 3 }], ['deploy'], ['signalingLost', 'warning'], ['audioLost', 'error']]);
  });

  it('the room expiring ends the share: guests are told, the volume is given back, a new link is needed', async () => {
    const s = sessions[0];
    ctl.togglePanel(true);
    s.opts.onEvent({ type: 'expired' });
    await vi.waitFor(() => expect(ctl.getSnapshot().stage).toBe('setup'));
    expect(s.stop).toHaveBeenCalledTimes(1);
    expect(serial.unlockVolume).toHaveBeenCalledWith({ key: 1 });
    expect(s.opts.track.stopped).toBe(true);
    expect(ctl.getSnapshot()).toMatchObject({ panelOpen: false, dialogOpen: false, link: null, password: null, session: null });
    expect(published.at(-1)).toEqual({ active: false, guests: 0, panelOpen: false, busy: false, audioLost: false, signalingLost: false, tabMuted: false });
    expect(notices.filter(n => n[0] === 'expired' || n[0] === 'stopped')).toEqual([['expired', 'warning']]);
  });

  it('publishes busy while starting and stopping, audioLost and signalingLost for the panel', async () => {
    const s = sessions[0];
    s.opts.onEvent({ type: 'signalingLost' });
    expect(published.at(-1).signalingLost).toBe(true);
    s.opts.onEvent({ type: 'signalingBack' });
    expect(published.at(-1).signalingLost).toBe(false);
    s.opts.onChange({ guests: [], audioLost: true, control: false });
    expect(published.at(-1).audioLost).toBe(true);
    let release;
    s.stop = vi.fn(() => new Promise(resolve => { release = resolve; }));
    const stopping = ctl.stop();
    expect(published.at(-1).busy).toBe(true);
    release();
    await stopping;
    expect(published.at(-1)).toMatchObject({ busy: false, active: false, audioLost: false, signalingLost: false, tabMuted: false });
  });

  it('offers guests band names and ranges only, from the device list', () => {
    const { bands } = sessions[0].opts.radio;
    const vhf = bands.find(b => b.name === 'VHF');
    expect(Object.keys(vhf).sort()).toEqual(['maxHz', 'minHz', 'name']);
    expect(vhf.minHz).toBeLessThan(vhf.maxHz);
  });

  it('says a volume press was refused at most once per toast lifetime', () => {
    ctl.volumeRefused();
    ctl.volumeRefused();
    clock += VOLUME_REFUSED_TOAST_MS;
    ctl.volumeRefused();
    expect(notices.filter(n => n[0] === 'volumeLocked')).toHaveLength(2);
  });

  it('tells guests at once when the tab goes away', () => {
    ctl.pageHide();
    expect(sessions[0].notifyStopping).toHaveBeenCalled();
  });

  it('Stop ends the session, gives the volume back and closes the panel', async () => {
    ctl.togglePanel(true);
    ctl.askStop();
    expect(ctl.getSnapshot().confirm).toEqual({ kind: 'stop' });
    const stopping = ctl.stop();
    // The room ending at the same moment ends nothing twice.
    sessions[0].opts.onEvent({ type: 'expired' });
    await stopping;
    await new Promise(resolve => { setTimeout(resolve, 0); });
    expect(sessions[0].stop).toHaveBeenCalled();
    expect(serial.unlockVolume).toHaveBeenCalledWith({ key: 1 });
    expect(sessions[0].opts.track.stopped).toBe(true);
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'setup', panelOpen: false, confirm: null, link: null, password: null });
    expect(published.at(-1)).toEqual({ active: false, guests: 0, panelOpen: false, busy: false, audioLost: false, signalingLost: false, tabMuted: false });
    expect(notices.filter(n => n[0] === 'stopped' || n[0] === 'expired' || n[0] === 'left')).toEqual([['stopped']]);
  });
});

describe('host controller: Mute this tab', () => {
  it('is off, and refused, until a share is active', () => {
    ctl.setTabMuted(true);
    expect(ctl.getSnapshot().tabMuted).toBe(false);
    expect(published.at(-1).tabMuted).toBe(false);
  });

  it('is published while sharing, leaves the clone and the volume lock alone, and a new reader of the same controller sees it', async () => {
    await rampFrom(47);
    const clone = sessions[0].opts.track;
    ctl.setTabMuted(true);
    expect(ctl.getSnapshot().tabMuted).toBe(true);
    expect(published.at(-1)).toMatchObject({ active: true, tabMuted: true });
    // a remounted host root subscribes to the same controller
    let seen = null;
    ctl.subscribe(() => { seen = ctl.getSnapshot(); });
    ctl.togglePanel(true);
    expect(seen.tabMuted).toBe(true);
    expect(clone.stopped).toBe(false);
    expect(clone.enabled).toBe(true);
    expect(serial.unlockVolume).not.toHaveBeenCalled();
    ctl.setTabMuted(false);
    expect(published.at(-1).tabMuted).toBe(false);
  });

  it('a radio lost does not end the share, so the mute stays', async () => {
    await rampFrom(47);
    ctl.setTabMuted(true);
    ctl.connectionChanged(false);
    expect(sessions[0].radioLost).toHaveBeenCalledTimes(1);
    expect(ctl.getSnapshot()).toMatchObject({ stage: 'active', tabMuted: true });
    expect(published.at(-1)).toMatchObject({ active: true, tabMuted: true });
  });

  it('Stop clears it, and so does an expired room', async () => {
    await rampFrom(47);
    ctl.setTabMuted(true);
    await ctl.stop();
    expect(ctl.getSnapshot().tabMuted).toBe(false);
    expect(published.at(-1).tabMuted).toBe(false);
    await rampFrom(47);
    ctl.setTabMuted(true);
    sessions.at(-1).opts.onEvent({ type: 'expired' });
    await vi.waitFor(() => expect(ctl.getSnapshot().stage).toBe('setup'));
    expect(ctl.getSnapshot().tabMuted).toBe(false);
    expect(published.at(-1).tabMuted).toBe(false);
  });
});

// Guests get deps.memorySlots, which the app reads from the radio once, at
// connect: the host reads the radio's memory again when guests get control,
// and tells guests "none" only when no read is on its way.
describe('host controller: the radio memory for guests', () => {
  const reads = () => serial.sendCommand.mock.calls.filter(([name]) => name === 'showMemorySlots').length;
  const SLOT = { slotNumber: 5, band: '31M', frequency: 9_500_000, mode: 'AM', name: 'BBC' };
  // Fake timers from the controller's creation on (its setTimer is setTimeout by default).
  async function share({ control = false } = {}) {
    vi.useFakeTimers();
    ctl = make();
    ctl.statusFrame({ frequencyHz: 9_580_000, volume: 47 });
    const started = ctl.start({ password: PW, control });
    await vi.advanceTimersByTimeAsync(0);
    await started;
    return sessions.at(-1);
  }
  const radioDump = list => ctl.bind({ ...deps, memorySlots: list }); // memorySlot events reached useMemorySlots
  afterEach(() => vi.useRealTimers());

  it('a share that starts with control on reads it once; one without control does not', async () => {
    await share();
    expect(reads()).toBe(0);
    await ctl.stop();
    ctl.statusFrame({ frequencyHz: 9_580_000, volume: 47 });
    const started = ctl.start({ password: PW, control: true });
    await vi.advanceTimersByTimeAsync(0);
    await started;
    expect(reads()).toBe(1);
  });

  it('switching control on reads it before the session tells guests; off does not; forced reads have a 2 s floor', async () => {
    const s = await share();
    ctl.setControl(true);
    expect(reads()).toBe(1);
    const readAt = serial.sendCommand.mock.invocationCallOrder.at(-1);
    expect(s.setControl.mock.invocationCallOrder.at(-1)).toBeGreaterThan(readAt);
    ctl.setControl(false);
    ctl.setControl(true);
    expect(reads()).toBe(1); // a host toggling control quickly sends one `$`
    clock += SLOTS_FORCED_FLOOR_MS + 1;
    ctl.setControl(true);
    expect(reads()).toBe(2);
  });

  it('a guest joining with control on reads it, at most once per 10 s; never with control off or a closed port', async () => {
    const s = await share({ control: true });
    s.opts.onEvent({ type: 'guestJoined', label: 1 });
    expect(reads()).toBe(1); // the start's own read is less than 10 s old
    clock += SLOTS_REREAD_MS + 1;
    s.opts.onEvent({ type: 'guestJoined', label: 2 });
    expect(reads()).toBe(2);
    s.opts.onEvent({ type: 'guestJoined', label: 3 });
    expect(reads()).toBe(2);
    clock += SLOTS_REREAD_MS + 1;
    serial.connected = false;
    s.opts.onEvent({ type: 'guestJoined', label: 4 });
    expect(reads()).toBe(2);
    serial.connected = true;
    ctl.setControl(false);
    s.opts.onEvent({ type: 'guestJoined', label: 5 });
    expect(reads()).toBe(2);
  });

  it('never while the host has unsaved slot edits, a file loaded and not uploaded, an upload running or an edit open', async () => {
    const pending = { ...SLOT, modified: true }; // an edit, or a slot loaded from a file (loadMemorySlots flags them)
    for (const extra of [{ memorySlots: [pending] }, { memoryBusy: true }, { memoryEditing: true }]) {
      serial.sendCommand.mockClear();
      deps = { ...deps, memorySlots: [], memoryBusy: false, memoryEditing: false, ...extra };
      await share({ control: true });
      ctl.setControl(false);
      clock += SLOTS_FORCED_FLOOR_MS + 1;
      ctl.setControl(true);
      sessions.at(-1).opts.onEvent({ type: 'guestJoined', label: 1 });
      expect(reads(), JSON.stringify(extra)).toBe(0);
      await ctl.stop();
      vi.useRealTimers();
    }
  });

  it('waits for a screenshot to end: the radio reads no input while it sends one', async () => {
    const s = await share();
    serial.screenshotMode = 'hex';
    ctl.setControl(true);
    expect(reads()).toBe(0);
    ctl.captureEnded(); // a recapture started at once: still busy
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(0);
    serial.screenshotMode = false;
    ctl.captureEnded();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(1);
    // Status frames flowing again also release a read that waited (a capture cancelled without an end).
    clock += SLOTS_REREAD_MS + 1;
    serial.screenshotMode = 'binary';
    s.opts.onEvent({ type: 'guestJoined', label: 1 });
    expect(reads()).toBe(1);
    serial.screenshotMode = false;
    ctl.statusFrame({ frequencyHz: 9_580_000, volume: 47 });
    expect(reads()).toBe(2);
  });

  it('a capture that starts while a read is on its way sends that read again, once (a hex image takes the dump)', async () => {
    const s = await share();
    ctl.setControl(true);
    expect(reads()).toBe(1);
    serial.screenshotMode = 'hex'; // the guests' trailing capture starts before the dump is in
    serial.screenshotMode = false;
    ctl.captureEnded();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(2);
    expect(s.opts.radio.guestSlots()).toBe(null); // still no "none" while the second read runs
    serial.screenshotMode = 'hex';
    serial.screenshotMode = false;
    ctl.captureEnded();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(2); // once
    await vi.advanceTimersByTimeAsync(SLOTS_REPLY_MS);
    expect(s.slotsChanged).toHaveBeenLastCalledWith([]);

    // A capture still running when the window closes: no "none"; the read goes again at its end.
    s.slotsChanged.mockClear();
    clock += SLOTS_FORCED_FLOOR_MS + 1;
    ctl.setControl(false);
    ctl.setControl(true);
    expect(reads()).toBe(3);
    serial.screenshotMode = 'hex';
    await vi.advanceTimersByTimeAsync(SLOTS_REPLY_MS + SLOTS_COALESCE_MS);
    expect(s.slotsChanged).not.toHaveBeenCalled();
    expect(s.opts.radio.guestSlots()).toBe(null);
    serial.screenshotMode = false;
    ctl.captureEnded();
    await vi.advanceTimersByTimeAsync(0);
    expect(reads()).toBe(4);
  });

  it('coalesces the list to one slotsChanged per dump', async () => {
    const s = await share();
    radioDump([SLOT]);
    radioDump([SLOT, { ...SLOT, slotNumber: 6 }]);
    radioDump([SLOT, { ...SLOT, slotNumber: 6 }, { ...SLOT, slotNumber: 7 }]);
    expect(s.slotsChanged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SLOTS_COALESCE_MS);
    expect(s.slotsChanged).toHaveBeenCalledTimes(1);
    expect(s.slotsChanged.mock.calls[0][0]).toHaveLength(3);
  });

  it('control on with an empty list: guests are told "none" only after the read had its time', async () => {
    const s = await share();
    ctl.setControl(true);
    expect(s.opts.radio.guestSlots()).toBe(null); // the session sends no slots with controlOn
    await vi.advanceTimersByTimeAsync(SLOTS_COALESCE_MS);
    expect(s.slotsChanged).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SLOTS_REPLY_MS);
    expect(s.slotsChanged).toHaveBeenLastCalledWith([]); // the radio answered with nothing
    // A dump that does come back goes out as it arrives.
    clock += SLOTS_FORCED_FLOOR_MS + 1;
    ctl.setControl(false);
    ctl.setControl(true);
    radioDump([SLOT]);
    await vi.advanceTimersByTimeAsync(SLOTS_COALESCE_MS);
    expect(s.slotsChanged).toHaveBeenLastCalledWith([SLOT]);
    expect(s.opts.radio.guestSlots()).toEqual([SLOT]);
  });

  it('while the radio is away, guests keep the list they have; once it is back the memory is read again', async () => {
    deps = { ...deps, memorySlots: [SLOT] };
    const s = await share({ control: true });
    await vi.advanceTimersByTimeAsync(SLOTS_REPLY_MS);
    s.slotsChanged.mockClear();
    ctl.connectionChanged(false);
    radioDump([]); // useMemorySlots clears its list on a disconnect
    await vi.advanceTimersByTimeAsync(SLOTS_REPLY_MS);
    expect(s.slotsChanged).not.toHaveBeenCalled();
    expect(s.opts.radio.guestSlots()).toBe(null);
    // Back, and the bridge's ramp found 47: the read goes out, "none" waits for it.
    clock += SLOTS_FORCED_FLOOR_MS + 1;
    ctl.statusFrame({ frequencyHz: 9_580_000, volume: 47 });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.radioBack).toHaveBeenCalled();
    expect(reads()).toBe(2);
    radioDump([SLOT]);
    await vi.advanceTimersByTimeAsync(SLOTS_COALESCE_MS);
    expect(s.slotsChanged).toHaveBeenLastCalledWith([SLOT]);
  });
});
