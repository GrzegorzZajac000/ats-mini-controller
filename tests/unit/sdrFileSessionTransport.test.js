// App code (not a port). The file session's transport in SdrService: the façade's results and
// refusals, the output held at 0 away from 1×, a capture stopped at the end
// of the file before the loop wraps, the discontinuity a seek is, the two
// events (structural 'sdrPlayback' only on a change, the 4 Hz clock only
// while playing), the file time on spectrum frames, the Media Session, and
// no health verdict for a source that counts no transfers. The file driver's
// heavy half is the fake (tests/unit/helpers/fakeIqSource.js) on the test's
// clock.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

const ctl = vi.hoisted(() => ({}));
vi.mock('@/sdr/sources/file/load.js', async () => {
  const { fakeFileDriverModule } = await import('./helpers/fakeIqSource.js');
  return fakeFileDriverModule(ctl, await vi.importActual('@/sdr/sources/file/load.js'));
});
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { fileDriverControl, fileProbe } = await import('./helpers/fakeIqSource.js');
const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');

// A cheap file: 48 kS/s (the lowest rate a file may have), 2 s long.
const RATE = 48_000;
const CENTRE = 145_000_000;
const START = '2026-10-24T10:00:00.000Z';
const probe = (over = {}) => fileProbe({ sampleRate: RATE, frames: RATE * 2, durationSec: 2, startedAt: START, ...over });
const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'FILE-T', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });

function listen(...events) {
  const seen = Object.fromEntries(events.map(e => [e, []]));
  const order = [];
  const handlers = events.map(e => [e, payload => { seen[e].push(payload); order.push([e, payload]); }]);
  for (const [e, h] of handlers) eventBus.on(e, h);
  return { seen, order, off: () => { for (const [e, h] of handlers) eventBus.off(e, h); } };
}

async function open(p = probe()) {
  expect(await sdrService.openIqFile(p)).toEqual({ ok: true });
  return ctl.sources.at(-1);
}

/** Fake time forward in 10 ms steps (the fake source's tick), letting promises settle. */
async function run(ms) {
  for (let t = 0; t < ms; t += 10) await vi.advanceTimersByTimeAsync(10);
}

beforeEach(() => {
  Object.assign(ctl, fileDriverControl());
  ctl.durationSec = 2;
  ctl.speeds = [0.5, 1, 2, 4];
  sdrService.profiles.sticks = {};
  // The display throttle remembers the last frame's performance.now(); a
  // test on faked timers leaves it ahead of the real clock, and the next
  // test's frames would all fall inside the "too soon" window.
  sdrService.lastDisplaySpectrumAt = -Infinity;
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  for (const id of sdrService.recordingEngine.activeEntryIds()) await sdrService.recordingEngine.cancel(id);
  await sdrService.disconnect();
  sdrService.masterGain = null;
  sdrService.audioCtx = null;
  sdrService.workletNode = null;
  sdrService.recordings = [];
  delete navigator.usb;
  delete navigator.mediaSession;
  delete globalThis.MediaMetadata;
  vi.restoreAllMocks();
});

describe('the transport façade', () => {
  it('outside a file session every call is notFile, and getPlaybackState is null', async () => {
    for (const call of [
      () => sdrService.playPlayback(), () => sdrService.pausePlayback(), () => sdrService.togglePlayback(),
      () => sdrService.seekPlayback(1), () => sdrService.setPlaybackLoop(true), () => sdrService.setPlaybackSpeed(2),
      () => sdrService.skipPlayback(10),
    ]) {
      expect(await call()).toEqual({ ok: false, reason: 'notFile' });
    }
    expect(sdrService.getPlaybackState()).toBeNull();
  });

  it('plays from 0 on open, pauses and plays, seeks to a frame, loops, and takes only offered speeds', async () => {
    ctl.now = () => 0;
    const source = await open();
    expect(sdrService.getPlaybackState()).toEqual({
      playing: true, ended: false, durationSec: 2, loop: false, speed: 1, speeds: [0.5, 1, 2, 4],
      canSeek: true, seekReason: null, speedReason: null, seekEpoch: 0, positionSec: 0,
    });
    expect(await sdrService.togglePlayback()).toEqual({ ok: true });
    expect(sdrService.getPlaybackState().playing).toBe(false);
    expect(await sdrService.playPlayback()).toEqual({ ok: true });
    expect(await sdrService.seekPlayback(1.25)).toEqual({ ok: true });
    expect(sdrService.getPlaybackState()).toMatchObject({ positionSec: 1.25, seekEpoch: 1 });
    expect(await sdrService.seekPlayback(Number.NaN)).toEqual({ ok: false, reason: 'invalid' });
    expect(await sdrService.skipPlayback(-10)).toEqual({ ok: true });
    expect(sdrService.getPlaybackState().positionSec).toBe(0);
    expect(await sdrService.setPlaybackLoop(true)).toEqual({ ok: true });
    expect(sdrService.getPlaybackState().loop).toBe(true);
    expect(await sdrService.setPlaybackSpeed(3)).toEqual({ ok: false, reason: 'invalid' });
    expect(await sdrService.setPlaybackSpeed(2)).toEqual({ ok: true });
    expect(sdrService.getPlaybackState().speed).toBe(2);
    expect(source.log.filter(([n]) => ['pause', 'play', 'seek', 'setLoop', 'setSpeed'].includes(n)).map(([n]) => n))
      .toEqual(['pause', 'play', 'seek', 'seek', 'setLoop', 'setSpeed']);
  });

  it('a capture holds seek and speed; a scan holds speed; at 2× nothing records and no scan starts', async () => {
    ctl.now = () => 0;
    await open();
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    expect(sdrService.getPlaybackState()).toMatchObject({ canSeek: false, seekReason: 'recording', speedReason: 'recording' });
    expect(await sdrService.seekPlayback(1)).toEqual({ ok: false, reason: 'recording' });
    expect(await sdrService.setPlaybackSpeed(2)).toEqual({ ok: false, reason: 'recording' });
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: false });
    await vi.waitFor(() => expect(sdrService.getPlaybackState().seekReason).toBeNull());
    expect(sdrService.setScannerOption('source', 'range')).toEqual({ ok: true });
    expect(sdrService.setScannerOption('stepHz', 1_000)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('fromHz', 144_990_000)).toEqual({ ok: true });
    expect(sdrService.setScannerOption('toHz', 145_010_000)).toEqual({ ok: true });
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(sdrService.getPlaybackState()).toMatchObject({ canSeek: true, speedReason: 'scanning' });
    expect(await sdrService.setPlaybackSpeed(2)).toEqual({ ok: false, reason: 'scanning' });
    sdrService.stopScan();
    expect(sdrService.getPlaybackState().speedReason).toBeNull();
    expect(await sdrService.setPlaybackSpeed(2)).toEqual({ ok: true });
    expect(await sdrService.startRecording()).toEqual({ ok: false, reason: 'speed' });
    expect(await sdrService.startScan()).toEqual({ ok: false, reason: 'speed' });
  });

  it('away from 1× the master output is held at 0, the user\'s mutes and volume untouched', async () => {
    ctl.now = () => 0;
    const calls = [];
    sdrService.audioCtx = { currentTime: 0, state: 'running', resume: async () => {}, suspend: async () => {} };
    sdrService.masterGain = { gain: { value: 1, setTargetAtTime: (value, ...rest) => calls.push([value, ...rest]) } };
    await open();
    sdrService.setVolume(60);
    expect(calls.at(-1)[0]).toBeCloseTo(0.6);
    expect(await sdrService.setPlaybackSpeed(2)).toEqual({ ok: true });
    expect(calls.at(-1)[0]).toBe(0);
    sdrService.setVolume(70);
    expect(calls.at(-1)[0]).toBe(0);
    expect(sdrService.settings.volume).toBe(70);
    expect(sdrService.vfos.every(v => v.muted === false)).toBe(true);
    expect(await sdrService.setPlaybackSpeed(1)).toEqual({ ok: true });
    expect(calls.at(-1)[0]).toBeCloseTo(0.7);
  });
});

describe('the end of the file', () => {
  it('with loop on, a running capture stops (fileEnded) before the wrap, and the file plays on from 0', async () => {
    vi.useFakeTimers();
    ctl.now = () => Date.now();
    await open();
    await sdrService.setPlaybackLoop(true);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const seen = listen('sdrRecordingAutoStopped', 'sdrPlayback');
    await run(2300);
    seen.off();
    const stop = seen.order.findIndex(([e, p]) => e === 'sdrRecordingAutoStopped' && p === 'fileEnded');
    const wrap = seen.order.findIndex(([e, p]) => e === 'sdrPlayback' && p?.seekEpoch === 1);
    expect(stop).toBeGreaterThanOrEqual(0);
    expect(wrap).toBeGreaterThan(stop);
    expect(sdrService.recordingEngine.active).toBe(false);
    expect(sdrService.getPlaybackState()).toMatchObject({ playing: true, ended: false, loop: true, seekEpoch: 1 });
    expect(sdrService.getPlaybackState().positionSec).toBeLessThan(1);
  });

  it('without loop the file parks at its end, still RUNNING; Play starts over (a discontinuity)', async () => {
    vi.useFakeTimers();
    ctl.now = () => Date.now();
    await open();
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const seen = listen('sdrRecordingAutoStopped');
    await run(2300);
    seen.off();
    expect(seen.seen.sdrRecordingAutoStopped).toEqual(['fileEnded']);
    expect(sdrService.status).toBe('running');
    expect(sdrService.getPlaybackState()).toMatchObject({ playing: false, ended: true, positionSec: 2 });
    expect(await sdrService.playPlayback()).toEqual({ ok: true });
    expect(sdrService.getPlaybackState()).toMatchObject({ playing: true, ended: false, positionSec: 0, seekEpoch: 1 });
  });
});

describe('a seek is a discontinuity', () => {
  it('the analyser, the RDS decode and the meters start over, and seekEpoch moves on', async () => {
    ctl.now = () => 0;
    await open();
    const reset = vi.spyOn(sdrService.spectrum, 'reset');
    const rds = vi.spyOn(sdrService, 'resetRds');
    const snaps = [...sdrService.channels.values()].map(channel => vi.spyOn(channel, 'snapSignalLevel'));
    expect(snaps.length).toBeGreaterThan(0);
    expect(await sdrService.seekPlayback(1)).toEqual({ ok: true });
    expect(reset).toHaveBeenCalledTimes(1);
    expect(rds).toHaveBeenCalledTimes(1);
    for (const snap of snaps) expect(snap).toHaveBeenCalledTimes(1);
    expect(sdrService.getPlaybackState().seekEpoch).toBe(1);
  });
});

describe('the two events', () => {
  it('sdrPlayback goes out only on structural changes; the clock ticks at 4 Hz while playing and is silent while paused', async () => {
    vi.useFakeTimers();
    ctl.now = () => Date.now();
    ctl.durationSec = 10;
    const seen = listen('sdrPlayback', 'sdrPlaybackClock');
    await open(probe({ frames: RATE * 10, durationSec: 10 }));
    expect(seen.seen.sdrPlayback).toHaveLength(1);
    expect(seen.seen.sdrPlayback[0]).not.toHaveProperty('positionSec');
    await run(2000);
    // Two seconds of playback: no structural event more (the position is the clock's).
    expect(seen.seen.sdrPlayback).toHaveLength(1);
    expect(seen.seen.sdrPlaybackClock.length).toBeGreaterThanOrEqual(7);
    expect(seen.seen.sdrPlaybackClock.length).toBeLessThanOrEqual(9);
    const last = seen.seen.sdrPlaybackClock.at(-1).positionSec;
    expect(last).toBeGreaterThan(1.5);
    expect(last).toBeLessThanOrEqual(2);
    await sdrService.pausePlayback();
    expect(seen.seen.sdrPlayback).toHaveLength(2);
    const ticks = seen.seen.sdrPlaybackClock.length;
    await run(1000);
    expect(seen.seen.sdrPlaybackClock).toHaveLength(ticks);
    // Positive control: a change that is structural goes out once.
    await sdrService.setPlaybackLoop(true);
    await sdrService.setPlaybackLoop(true);
    expect(seen.seen.sdrPlayback).toHaveLength(3);
    seen.off();
    await sdrService.disconnect();
    expect(seen.seen.sdrPlayback).toHaveLength(3);
  });

  it('closing the file says so once (null) and stops the clock', async () => {
    vi.useFakeTimers();
    ctl.now = () => Date.now();
    await open();
    const seen = listen('sdrPlayback', 'sdrPlaybackClock');
    await sdrService.disconnect();
    await run(1000);
    seen.off();
    expect(seen.seen.sdrPlayback).toEqual([null]);
    expect(seen.seen.sdrPlaybackClock).toEqual([]);
  });
});

describe('the file clock on spectrum frames', () => {
  it('a file session\'s frames carry the start plus the position; a stick\'s carry null', async () => {
    ctl.now = () => 0;
    const source = await open();
    sdrService.settings.frameRate = 60;
    const seen = listen('sdrSpectrum');
    await sdrService.seekPlayback(1.5);
    const block = { I: new Float32Array(4096).fill(0.01), Q: new Float32Array(4096) };
    for (let i = 0; i < 6; i++) {
      source.emitRadio({ type: 'samples', ...block });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    seen.off();
    expect(seen.seen.sdrSpectrum.length).toBeGreaterThan(0);
    expect(seen.seen.sdrSpectrum.at(-1).fileMs).toBe(Date.parse(START) + 1500);
    await sdrService.disconnect();
    // Unknown start: the position alone.
    await open(probe({ startedAt: null }));
    expect(sdrService.fileClockMs()).toBe(0);
    await sdrService.disconnect();
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.settings.frameRate = 60;
    const live = listen('sdrSpectrum');
    const stick = radios.at(-1);
    for (let i = 0; i < 6; i++) {
      stick.emit({ type: 'samples', I: new Float32Array(16_384).fill(0.01), Q: new Float32Array(16_384) });
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    live.off();
    expect(live.seen.sdrSpectrum.length).toBeGreaterThan(0);
    expect(live.seen.sdrSpectrum.at(-1).fileMs).toBeNull();
  });
});

describe('the Media Session', () => {
  function stubMediaSession() {
    const handlers = new Map();
    const positions = [];
    navigator.mediaSession = {
      metadata: null,
      playbackState: 'none',
      setActionHandler: (action, handler) => handlers.set(action, handler),
      setPositionState: state => positions.push(state),
    };
    globalThis.MediaMetadata = class {
      constructor(init) { Object.assign(this, init); }
    };
    return { handlers, positions };
  }

  it('names the file, follows the transport, keeps the position, and clears its handlers on close', async () => {
    ctl.now = () => 0;
    const { handlers, positions } = stubMediaSession();
    await open();
    expect(navigator.mediaSession.metadata).toMatchObject({ title: 'capture.wav', artist: 'IQ recording' });
    expect(navigator.mediaSession.playbackState).toBe('playing');
    for (const action of ['play', 'pause', 'seekto', 'seekbackward', 'seekforward']) {
      expect(handlers.get(action)).toBeTypeOf('function');
    }
    expect(positions.at(-1)).toEqual({ duration: 2, position: 0, playbackRate: 1 });
    await handlers.get('pause')();
    expect(navigator.mediaSession.playbackState).toBe('paused');
    await handlers.get('seekto')({ seekTime: 1 });
    expect(positions.at(-1)).toEqual({ duration: 2, position: 1, playbackRate: 1 });
    await handlers.get('seekbackward')({});
    expect(sdrService.getPlaybackState().positionSec).toBe(0);
    await sdrService.setPlaybackSpeed(2);
    expect(positions.at(-1).playbackRate).toBe(2);
    await sdrService.disconnect();
    for (const action of ['play', 'pause', 'seekto', 'seekbackward', 'seekforward']) {
      expect(handlers.get(action)).toBeNull();
    }
  });
});

describe('health', () => {
  it('a file counts no transfers: no drop or throughput verdict over 5 s', async () => {
    vi.useFakeTimers();
    ctl.now = () => Date.now();
    await open();
    const seen = listen('sdrHealth');
    await run(5000);
    seen.off();
    expect(seen.seen.sdrHealth.length).toBeGreaterThanOrEqual(9);
    for (const health of seen.seen.sdrHealth) {
      expect(health.stats).toBeNull();
      expect(health.streamHealth.dropping).toBe(false);
      expect(health).not.toHaveProperty('clipped');
    }
  });
});

describe('integration: the transport over the file driver\'s own source', () => {
  it('plays, ticks its clock, seeks, pauses and loops a real WAV', async () => {
    const { wavBytes, fileOf } = await import('./helpers/iqFileFixtures.js');
    ctl.real = true;
    const bytes = wavBytes({ format: 'cs16', rate: RATE, frames: RATE });
    const probed = await sdrService.probeIqFile([fileOf(bytes, 'real.wav')]);
    expect(probed.ok).toBe(true);
    const seen = listen('sdrPlayback', 'sdrPlaybackClock');
    expect(await sdrService.openIqFile(probed.probe, { centreHz: CENTRE })).toEqual({ ok: true });
    await vi.waitFor(() => expect(seen.seen.sdrPlaybackClock.length).toBeGreaterThan(0), { timeout: 3000 });
    expect(await sdrService.seekPlayback(0.5)).toEqual({ ok: true });
    expect(sdrService.getPlaybackState()).toMatchObject({ seekEpoch: 1 });
    expect(sdrService.getPlaybackState().positionSec).toBeGreaterThanOrEqual(0.5);
    expect(await sdrService.setPlaybackLoop(true)).toEqual({ ok: true });
    expect(await sdrService.pausePlayback()).toEqual({ ok: true });
    expect(sdrService.getPlaybackState()).toMatchObject({ playing: false, loop: true });
    seen.off();
    expect(seen.seen.sdrPlayback.at(-1)).toMatchObject({ playing: false, loop: true, seekEpoch: 1, speeds: [0.5, 1, 2, 4] });
  });
});
