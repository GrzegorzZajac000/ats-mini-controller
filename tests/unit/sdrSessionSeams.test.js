import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

// The default sample rate is 1.8 MS/s. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// The service seams the VFO bar, the R key, the lost banner and
// the multi-VFO work build on. The engine's Radio is faked as in
// sdrStreamLoss.test.js (tests/unit/helpers/fakeSdrRadio.js).
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios: radioList } = await import('./helpers/fakeSdrRadio.js');
const radios = { list: radioList };
const { default: sdrService, MAX_VFOS } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'LOSS', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const block = n => ({ type: 'samples', I: new Float32Array(n).fill(0.1), Q: new Float32Array(n).fill(-0.1) });

// The service is a singleton and the VFO cases add VFOs: each case starts
// from the receiver the module started with.
const FIRST_VFOS = JSON.stringify(sdrService.vfos);
const FIRST_ACTIVE = sdrService.activeVfoId;

beforeEach(() => {
  radioList.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.recordingFolder = null;
  sdrService.recordingEngine.disarmSchedule();
  sdrService.vfos = JSON.parse(FIRST_VFOS);
  sdrService.activeVfoId = FIRST_ACTIVE;
  delete navigator.usb;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('toggleRecording', () => {
  it('starts when idle and stops the whole session when one runs', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const engine = sdrService.recordingEngine;
    const start = vi.spyOn(engine, 'start').mockResolvedValue({ ok: true });
    const stop = vi.spyOn(engine, 'stop').mockResolvedValue(true);
    const ids = vi.spyOn(engine, 'activeEntryIds').mockReturnValue([]);
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: true });
    expect(start).toHaveBeenCalledTimes(1);
    ids.mockReturnValue(['rec-a', 'rec-b']);
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: false });
    expect(stop).toHaveBeenCalledWith('rec-a');
  });

  it('refuses without a stick and starts nothing', async () => {
    const start = vi.spyOn(sdrService.recordingEngine, 'start');
    expect(await sdrService.toggleRecording()).toEqual({ ok: false, reason: 'notRunning' });
    expect(start).not.toHaveBeenCalled();
  });

  it("passes the engine's refusal through", async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setRecordMode('iq'); // IQ without a folder
    expect(await sdrService.toggleRecording()).toEqual({ ok: false, reason: 'iqNeedsFolder' });
  });

  it('a second press while one toggle runs gets that toggle, not a busy refusal', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    let release;
    const start = vi.spyOn(sdrService.recordingEngine, 'start')
      .mockImplementation(() => new Promise(resolve => { release = () => resolve({ ok: true }); }));
    const first = sdrService.toggleRecording();
    const second = sdrService.toggleRecording();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    release();
    expect(await first).toEqual({ ok: true, started: true });
    expect(await second).toEqual({ ok: true, started: true });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('really records and really stops, both files of an audio + IQ session', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: true });
    expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(1);
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: false });
    expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(0);
    expect(sdrService.recordingEngine.active).toBe(false);
  });
});

describe('toggleRecording while a stopped capture still finalises', () => {
  // engine.stop() ends the session at once, but the rows stay 'active' until
  // finalizeSink is done (seconds for a big IQ file). The UI shows Stop all
  // that time, so a press then must not start a new capture.
  // A failed case must still let the files finish, or the disconnect after
  // it waits for them for good.
  let releaseHeld = null;
  afterEach(() => releaseHeld?.());
  async function heldFinalize() {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: true });
    const engine = sdrService.recordingEngine;
    const finalize = engine.finalizeSink.bind(engine);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    releaseHeld = release;
    vi.spyOn(engine, 'finalizeSink').mockImplementation(async sink => {
      await held;
      return finalize(sink);
    });
    const start = vi.spyOn(engine, 'start');
    return { engine, start, release };
  }

  it('a press after another surface stopped it (the Output row) neither starts nor stops anything: it is told the file is still saving', async () => {
    const { engine, start, release } = await heldFinalize();
    const [row] = sdrService.recordings.filter(r => r.status === 'active');
    const stopping = sdrService.stopRecording(row.id);
    expect(engine.activeEntryIds()).toEqual([]);
    expect(sdrService.recordings.find(r => r.id === row.id)).toMatchObject({ status: 'active', saving: true });
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: false, saving: true });
    expect(start).not.toHaveBeenCalled();
    release();
    expect(await stopping).toBe(true);
    expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(0);
    // Finished: the next press starts again.
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: true });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('an auto-stop (the time limit) finalising behind the user is the same', async () => {
    const { engine, start, release } = await heldFinalize();
    const [id] = engine.activeEntryIds();
    const stopping = engine.stop(id);
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: false, saving: true });
    expect(start).not.toHaveBeenCalled();
    release();
    await stopping;
  });

  it('a second press while the R key\'s own stop finalises is told it is saving; the first resolves as the stop', async () => {
    const { start, release } = await heldFinalize();
    const first = sdrService.toggleRecording();
    await vi.waitFor(() => expect(sdrService.recordings.some(r => r.saving)).toBe(true));
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: false, saving: true });
    release();
    expect(await first).toEqual({ ok: true, started: false });
    expect(start).not.toHaveBeenCalled();
    // Saved: the row is finished and no longer saving.
    expect(sdrService.recordings.at(-1)).toMatchObject({ status: 'done', saving: false });
  });
});

describe('a capture whose file cannot be finished', () => {
  it('leaves no row active: it ends failed, one writeError is said, and Record starts again', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: true });
    const engine = sdrService.recordingEngine;
    vi.spyOn(engine, 'finalizeSink').mockRejectedValueOnce(new RangeError('Array buffer allocation failed'));
    const reasons = [];
    const onAuto = reason => reasons.push(reason);
    eventBus.on('sdrRecordingAutoStopped', onAuto);
    try {
      expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: false });
    } finally {
      eventBus.off('sdrRecordingAutoStopped', onAuto);
    }
    expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(0);
    expect(sdrService.recordings.at(-1)).toMatchObject({ status: 'failed', saving: false });
    expect(reasons).toEqual(['writeError']);
    const start = vi.spyOn(engine, 'start');
    expect(await sdrService.toggleRecording()).toEqual({ ok: true, started: true });
    expect(start).toHaveBeenCalledTimes(1);
  });
});

describe('the recording epoch belongs to the start in flight', () => {
  it('a refused second start does not relabel a start begun on a stream that has since ended', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    const engine = sdrService.recordingEngine;
    const openSink = engine.openSink.bind(engine);
    let release;
    const held = new Promise(resolve => { release = resolve; });
    vi.spyOn(engine, 'openSink').mockImplementationOnce(async (...args) => { await held; return openSink(...args); });
    const first = sdrService.startRecording();
    // The stream the first start began on ends, and a new one runs (what a
    // loss and a quick reconnect do to the epoch) while its files still open.
    sdrService.streamEpoch++;
    expect(await sdrService.startRecording()).toEqual({ ok: false, reason: 'busy' });
    release();
    expect(await first).toEqual({ ok: false, reason: 'notRunning' });
    expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(0);
    expect(engine.active).toBe(false);
  });
});

describe('stopActiveRecording', () => {
  it('is false with nothing running and true once it stopped a session', async () => {
    expect(await sdrService.stopActiveRecording()).toBe(false);
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    expect(await sdrService.stopActiveRecording()).toBe(true);
    expect(sdrService.recordingEngine.active).toBe(false);
    expect(await sdrService.stopActiveRecording()).toBe(false);
  });
});

describe('removeVfo / reinsertVfo', () => {
  it('returns what it removed and puts it back in place, id, fields and focus included', () => {
    sdrService.addVfo(144_800_000, 'nfm'); // B, active
    sdrService.addVfo(118_100_000, 'am'); // C, active
    sdrService.setVfoSolo('B', true);
    sdrService.setActiveVfo('B');
    const removed = sdrService.removeVfo('B');
    expect(removed).toMatchObject({ index: 1, wasActive: true, vfo: { id: 'B', freqHz: 144_800_000, solo: true } });
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A', 'C']);
    expect(sdrService.reinsertVfo(removed)).toBe('B');
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A', 'B', 'C']);
    expect(sdrService.activeVfoId).toBe('B');
    expect(sdrService.reinsertVfo(removed)).toBeNull(); // the id is taken
  });

  it('refuses the last VFO', () => {
    while (sdrService.vfos.length > 1) sdrService.removeVfo(sdrService.vfos.at(-1).id);
    expect(sdrService.removeVfo(sdrService.vfos[0].id)).toBeNull();
  });

  it('is null for an unknown id and leaves the list alone', () => {
    sdrService.addVfo(144_800_000, 'nfm');
    expect(sdrService.removeVfo('Z')).toBeNull();
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A', 'B']);
  });

  it("hands out a deep copy and keeps none of the caller's objects on the way back", () => {
    sdrService.addVfo(144_800_000, 'nfm');
    sdrService.addManualNotch('B', 1000);
    const original = sdrService.vfos.find(v => v.id === 'B');
    const removed = sdrService.removeVfo('B');
    expect(removed.vfo).toEqual(original);
    expect(removed.vfo).not.toBe(original);
    expect(removed.vfo.manualNotches).not.toBe(original.manualNotches);
    expect(sdrService.reinsertVfo(removed)).toBe('B');
    const restored = sdrService.vfos.find(v => v.id === 'B');
    expect(restored).toEqual(original);
    // An Undo toast that keeps `removed` around cannot edit the receiver through it.
    removed.vfo.manualNotches.push(2000);
    removed.vfo.freqHz = 1;
    expect(restored.manualNotches).toEqual([1000]);
    expect(restored.freqHz).toBe(144_800_000);
  });

  it('an inactive VFO comes back inactive; the active one stays', () => {
    sdrService.addVfo(144_800_000, 'nfm');
    sdrService.addVfo(118_100_000, 'am');
    sdrService.setActiveVfo('C');
    const removed = sdrService.removeVfo('B');
    expect(removed).toMatchObject({ index: 1, wasActive: false });
    expect(sdrService.reinsertVfo(removed)).toBe('B');
    expect(sdrService.activeVfoId).toBe('C');
  });

  it('refuses at the VFO cap', () => {
    sdrService.addVfo(144_800_000, 'nfm');
    const removed = sdrService.removeVfo('B');
    while (sdrService.vfos.length < MAX_VFOS) sdrService.addVfo(100_000_000, 'wfm');
    // An id nobody holds, so only the cap can refuse it.
    expect(sdrService.reinsertVfo({ ...removed, vfo: { ...removed.vfo, id: 'Y' } })).toBeNull();
    expect(sdrService.vfos).toHaveLength(MAX_VFOS);
  });

  it('while streaming, the restored VFO gets a channel again and publishes', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.addVfo(145_600_000, 'nfm');
    const removed = sdrService.removeVfo('B');
    expect(sdrService.channels.has('B')).toBe(false);
    const published = [];
    const onVfos = next => published.push(next);
    eventBus.on('sdrVfos', onVfos);
    try {
      expect(sdrService.reinsertVfo(removed)).toBe('B');
    } finally {
      eventBus.off('sdrVfos', onVfos);
    }
    expect(sdrService.channels.has('B')).toBe(true);
    expect(published.at(-1)).toMatchObject({ activeVfoId: 'B' });
    expect(published.at(-1).vfos.map(v => v.id)).toEqual(['A', 'B']);
    expect(sdrService.profiles.sticks['3034:10296:LOSS'].vfos.map(v => v.id)).toEqual(['A', 'B']);
  });
});

describe('VFOs outside the capture are silent', () => {
  it('neither demodulates nor mixes them and reports them outside', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true); // VFO A 145.5 MHz centred, 2.4 MS/s
    sdrService.addVfo(150_000_000, 'nfm'); // B: 4.5 MHz away
    sdrService.setActiveVfo('A');
    sdrService.setVfoMuted('A', true); // only B could be heard
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    const levels = [];
    const onLevels = next => levels.push(next);
    eventBus.on('sdrLevels', onLevels);
    try {
      const process = vi.spyOn(sdrService.channels.get('B'), 'process');
      sdrService.lastLevelsAt = -Infinity;
      radios.list.at(-1).emit(block(4096));
      expect(process).not.toHaveBeenCalled();
      expect(posted).toHaveLength(0);
      expect(levels.at(-1)).toMatchObject({ A: { outside: false }, B: { outside: true, open: false, dbfs: -120 } });
    } finally {
      eventBus.off('sdrLevels', onLevels);
      sdrService.workletNode = null;
    }
  });

  it('the exact outside entry, and audible again once back in the capture, with its meter snapped once', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    await sdrService.recenter(145_500_000); // centred on A (connect starts off it)
    sdrService.addVfo(150_000_000, 'nfm');
    sdrService.setVfoTuningMode('B', 'free'); // a tune that leaves the capture where it is
    sdrService.setActiveVfo('A');
    sdrService.setVfoMuted('A', true);
    const posted = [];
    sdrService.workletNode = { port: { postMessage: message => posted.push(message) } };
    const levels = [];
    const onLevels = next => levels.push(next);
    eventBus.on('sdrLevels', onLevels);
    try {
      const channel = sdrService.channels.get('B');
      const process = vi.spyOn(channel, 'process');
      const snap = vi.spyOn(channel, 'snapSignalLevel');
      sdrService.lastLevelsAt = -Infinity;
      radios.list.at(-1).emit(block(4096));
      expect(levels.at(-1).B).toEqual({ dbfs: -120, open: false, floor: -100, stereo: false, outside: true });
      // Back inside the capture without a recentre (a free tune moves only the NCO).
      await sdrService.tune('B', 145_600_000);
      expect(sdrService.captureCenterHz).toBe(145_500_000);
      snap.mockClear();
      sdrService.lastLevelsAt = -Infinity;
      radios.list.at(-1).emit(block(4096));
      expect(process).toHaveBeenCalledTimes(1);
      expect(posted).toHaveLength(1);
      expect(levels.at(-1).B).toMatchObject({ outside: false });
      expect(snap).toHaveBeenCalledTimes(1);
      radios.list.at(-1).emit(block(4096));
      expect(snap).toHaveBeenCalledTimes(1); // once on the way back, not per block
    } finally {
      eventBus.off('sdrLevels', onLevels);
      sdrService.workletNode = null;
    }
  });

  it('a VFO the capture comes back to by itself (a wider rate) is snapped once, on the first block it is heard', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true); // 2.4 MS/s: ±1.2 MHz
    await sdrService.recenter(145_500_000); // centred on A (connect starts off it)
    sdrService.addVfo(146_500_000, 'nfm'); // 1 MHz up: inside
    sdrService.setActiveVfo('A');
    await sdrService.setDecimation(2); // ±600 kHz: B falls outside
    const channel = sdrService.channels.get('B');
    const process = vi.spyOn(channel, 'process');
    const snap = vi.spyOn(channel, 'snapSignalLevel');
    radios.list.at(-1).emit(block(4096));
    expect(process).not.toHaveBeenCalled();
    // Decimation back to 1: the channels follow the rate, nothing snaps them.
    await sdrService.setDecimation(1);
    expect(snap).not.toHaveBeenCalled();
    radios.list.at(-1).emit(block(4096));
    radios.list.at(-1).emit(block(4096));
    expect(process).toHaveBeenCalledTimes(2);
    expect(snap).toHaveBeenCalledTimes(1);
  });

  it('the squelch gate of an outside active VFO reads closed (a gated capture does not record its stale state)', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoTuningMode('A', 'free');
    const channel = sdrService.channels.get('A');
    vi.spyOn(channel, 'isSquelchOpen').mockReturnValue(true);
    expect(sdrService.recordingEngine.deps.isSquelchOpen()).toBe(true);
    await sdrService.tune('A', 150_000_000);
    expect(sdrService.isVfoInCapture('A')).toBe(false);
    expect(sdrService.recordingEngine.deps.isSquelchOpen()).toBe(false);
  });
});

describe('Auto squelch and audio captures with nothing audible', () => {
  it('Auto squelch refuses a VFO out of view (no floor to measure) and works again once it is back', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoTuningMode('A', 'free');
    await sdrService.tune('A', 150_000_000);
    // The threshold is the whole-dB field (the receiver has no 0–100 level).
    const before = sdrService.getActiveVfo().squelchDbfs;
    expect(before).toEqual(expect.any(Number));
    const emitted = vi.fn();
    eventBus.on('sdrVfos', emitted);
    try {
      expect(sdrService.autoSquelch('A')).toBe(false);
      expect(sdrService.getActiveVfo().squelchDbfs).toBe(before);
      expect(emitted).not.toHaveBeenCalled();
    } finally {
      eventBus.off('sdrVfos', emitted);
    }
    await sdrService.tune('A', 145_600_000);
    expect(sdrService.autoSquelch('A')).toBe(true);
  });

  it('an audio capture keeps time while every VFO is muted (silence of the block length, no drift)', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true); // 2.4 MS/s: 4096 samples = 81.92 frames at 48 kHz
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setVfoMuted('A', true);
    sdrService.setRecordMode('audio');
    sdrService.setSquelchGate(false);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const sink = sdrService.recordingEngine.sinkFor('audio');
    for (let i = 0; i < 25; i++) radios.list.at(-1).emit(block(4096));
    expect(sink.frames).toBe(2048); // 25 × 81.92, the fractions carried
  });

  it('a gated capture whose only VFO is out of view reports paused', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoTuningMode('A', 'free');
    await sdrService.tune('A', 150_000_000);
    sdrService.setRecordMode('audio');
    sdrService.setSquelchGate(true);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const row = () => sdrService.recordings.find(r => r.status === 'active');
    expect(row().paused).toBe(false);
    radios.list.at(-1).emit(block(4096));
    expect(row().paused).toBe(true);
    expect(sdrService.recordingEngine.sinkFor('audio').frames).toBe(0);
  });
});
