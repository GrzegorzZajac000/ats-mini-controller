import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { RecordingEngine } from '@/sdr/recording/engine';

// The default sample rate is 1.8 MS/s. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// Seams in SdrService.js (and engine.js for one of
// them): an audio capture with no audio graph, a SigMF start the stream end
// overtook while its meta was being written, a tune or a recentre the stick
// refused, and an Undo across a stick change.
// The engine's Radio is faked as in sdrSessionSeams.test.js.
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'FIX', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const OTHER_STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'OTHER', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });
const KEY = '3034:10296:FIX';
const block = n => ({ type: 'samples', I: new Float32Array(n).fill(0.1), Q: new Float32Array(n).fill(-0.1) });
const deferred = () => {
  let release;
  const promise = new Promise(resolve => { release = resolve; });
  return { promise, release };
};

// A folder like the File System Access API's, whose `.sigmf-meta` writable
// can be held open (`metaGate`): the start then waits in its meta write.
function fakeFolder({ metaGate = null } = {}) {
  const files = new Map();
  const metaOpened = deferred();
  return {
    files,
    metaOpened: metaOpened.promise,
    name: 'captures',
    removeEntry: vi.fn(async name => { files.delete(name); }),
    getFileHandle: async (name, options = {}) => {
      if (!files.has(name)) {
        if (!options.create) throw Object.assign(new Error('not found'), { name: 'NotFoundError' });
        const file = { writes: [] };
        file.handle = {
          createWritable: async () => {
            if (name.endsWith('.sigmf-meta') && metaGate) {
              metaOpened.release();
              await metaGate;
            }
            return { write: async chunk => { file.writes.push(chunk); }, close: async () => {} };
          },
        };
        files.set(name, file);
      }
      return files.get(name).handle;
    },
  };
}

const FIRST_VFOS = JSON.stringify(sdrService.vfos);
const FIRST_ACTIVE = sdrService.activeVfoId;

beforeEach(() => {
  radios.length = 0;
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
  vi.restoreAllMocks();
});

describe('an audio capture while the audio graph never started', () => {
  it('records the mix it would have played, block for block', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true); // ensureAudio mocked: no worklet
    expect(sdrService.workletNode).toBeNull();
    vi.spyOn(sdrService, 'downloadBlob').mockImplementation(() => {});
    sdrService.setRecordMode('audio');
    sdrService.setSquelchGate(false);
    expect(await sdrService.startRecording()).toEqual({ ok: true });
    const sink = sdrService.recordingEngine.sinkFor('audio');
    for (let i = 0; i < 25; i++) radios.at(-1).emit(block(4096));
    // 25 × 4096 samples at 2.4 MS/s is 2048 frames at 48 kHz (a channel's
    // resampler rounds each block, so a frame or two either way).
    expect(sink.frames).toBeGreaterThanOrEqual(2040);
    expect(sink.frames).toBeLessThanOrEqual(2056);
  });

  it('does not mix at all with no audio graph and nothing recording', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const master = vi.spyOn(sdrService.master, 'processStereo');
    radios.at(-1).emit(block(4096));
    expect(master).not.toHaveBeenCalled();
  });
});

describe('a SigMF start the stream end overtook while its meta was written', () => {
  it('is abandoned on a loss: no row, no file, nothing "saved", and the start says the stream ended', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const gate = deferred();
    const folder = fakeFolder({ metaGate: gate.promise });
    sdrService.recordingFolder = folder;
    sdrService.setRecordMode('iq');
    sdrService.setIqFormat('sigmf');
    const rowsBefore = sdrService.recordings.length;
    const starting = sdrService.startRecording();
    await folder.metaOpened;
    radios.at(-1).emit({ type: 'error', error: new Error('gone') });
    expect(sdrService.error).toMatchObject({ code: 'lost', recordingSaved: false });
    gate.release();
    expect(await starting).toEqual({ ok: false, reason: 'notRunning' });
    expect(sdrService.recordings).toHaveLength(rowsBefore);
    expect(sdrService.recordingEngine.active).toBe(false);
    expect(folder.files.size).toBe(0);
  });

  it('a start whose meta write ends normally still goes live with its rows', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const gate = deferred();
    const folder = fakeFolder({ metaGate: gate.promise });
    sdrService.recordingFolder = folder;
    sdrService.setRecordMode('iq');
    sdrService.setIqFormat('sigmf');
    const starting = sdrService.startRecording();
    await folder.metaOpened;
    // No row while the files are still being written: a row is only ever a live capture.
    expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(0);
    gate.release();
    expect(await starting).toEqual({ ok: true });
    expect(sdrService.recordings.filter(r => r.status === 'active')).toHaveLength(1);
    expect([...folder.files.keys()].sort()).toEqual([expect.stringMatching(/\.sigmf-data$/), expect.stringMatching(/\.sigmf-meta$/)]);
  });

  it('the engine refuses a start whose rate was announced to change during the meta write', async () => {
    const gate = deferred();
    const folder = fakeFolder({ metaGate: gate.promise });
    const entries = [];
    const engine = new RecordingEngine({
      now: () => 0,
      addEntry: vi.fn(entry => { const row = { id: `rec-${entries.length}`, ...entry }; entries.push(row); return row; }),
      progressEntry: vi.fn(),
      finishEntry: vi.fn(),
      setPaused: vi.fn(),
      getFolder: () => folder,
      getSampleRate: () => 2_400_000,
      getAudioRate: () => 48_000,
      getCenterHz: () => 98_800_000,
      isSquelchOpen: () => true,
      onAutoStop: vi.fn(),
    });
    const starting = engine.start({ fileBase: 'cap', mode: 'iq', audioFormat: 'wav16', iqFormat: 'sigmf' });
    await folder.metaOpened;
    expect(await engine.handleSampleRateChange(1_024_000)).toBe(false);
    gate.release();
    expect(await starting).toEqual({ ok: false, reason: 'rateChanged' });
    expect(entries).toHaveLength(0);
    expect(engine.active).toBe(false);
    expect(folder.files.size).toBe(0);
  });
});

describe('a tune the stick refuses rolls back', () => {
  const refuse = () => vi.spyOn(radios.at(-1), 'setFrequency').mockRejectedValue(new Error('PLL not locked'));

  it('sticky past the edge: the old frequency, persisted, one sdrVfos, and the error still reaches the caller', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true); // A: 145.5 MHz, sticky
    refuse();
    const published = [];
    const onVfos = next => published.push(next);
    eventBus.on('sdrVfos', onVfos);
    try {
      await expect(sdrService.tune('A', 98_900_000)).rejects.toThrow('PLL not locked');
    } finally {
      eventBus.off('sdrVfos', onVfos);
    }
    expect(sdrService.vfos.find(v => v.id === 'A').freqHz).toBe(145_500_000);
    expect(sdrService.captureCenterHz).toBe(145_500_000 - 600_000 /* where connect put it: VFO A a quarter of the rate off DC */);
    expect(published).toHaveLength(1);
    expect(published[0].vfos.find(v => v.id === 'A').freqHz).toBe(145_500_000);
    expect(sdrService.profiles.sticks[KEY].vfos.find(v => v.id === 'A').freqHz).toBe(145_500_000);
  });

  it('centre tuning too', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.setVfoTuningMode('A', 'centre');
    refuse();
    await expect(sdrService.tune('A', 145_510_000)).rejects.toThrow('PLL not locked');
    expect(sdrService.vfos.find(v => v.id === 'A').freqHz).toBe(145_500_000);
  });

  it('a later tune that went through meanwhile is not rolled back', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    const held = deferred();
    vi.spyOn(radios.at(-1), 'setFrequency').mockImplementationOnce(async () => {
      await held.promise;
      throw new Error('PLL not locked');
    });
    const first = sdrService.tune('A', 98_900_000); // recentres: held
    await sdrService.tune('A', 145_600_000); // inside the capture: an NCO move, done
    held.release();
    await expect(first).rejects.toThrow('PLL not locked');
    expect(sdrService.vfos.find(v => v.id === 'A').freqHz).toBe(145_600_000);
  });
});

describe('a recentre the stick refuses, started by requestVfo', () => {
  it('rejects nothing unhandled, rolls back and says so once on sdrRecenterFailed', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.addVfo(150_000_000, 'nfm'); // B, outside the capture
    sdrService.setActiveVfo('A');
    sdrService.setAutoRecentre(true); // recentre without asking
    vi.spyOn(radios.at(-1), 'setFrequency').mockRejectedValue(new Error('PLL not locked'));
    const failed = [];
    const onFailed = detail => failed.push(detail);
    eventBus.on('sdrRecenterFailed', onFailed);
    try {
      expect(sdrService.requestVfo('B')).toBeUndefined();
      await vi.waitFor(() => expect(failed).toHaveLength(1));
    } finally {
      eventBus.off('sdrRecenterFailed', onFailed);
    }
    expect(failed[0]).toEqual({ vfoId: 'B', freqHz: 150_000_000 });
    expect(sdrService.activeVfoId).toBe('A');
    expect(sdrService.captureCenterHz).toBe(145_500_000 - 600_000 /* where connect put it: VFO A a quarter of the rate off DC */);
    expect(sdrService.vfos.find(v => v.id === 'B').freqHz).toBe(150_000_000);
  });

  it("the dialog's confirm path resolves false instead of rejecting", async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.addVfo(150_000_000, 'nfm');
    sdrService.setActiveVfo('A');
    vi.spyOn(radios.at(-1), 'setFrequency').mockRejectedValue(new Error('PLL not locked'));
    expect(await sdrService.activateVfoWithRecenter('B')).toBe(false);
    expect(sdrService.activeVfoId).toBe('A');
    vi.restoreAllMocks();
    vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
    expect(await sdrService.activateVfoWithRecenter('B')).toBe(true);
    expect(sdrService.activeVfoId).toBe('B');
    // A quarter of the rate off the VFO, toward the old centre.
    expect(sdrService.captureCenterHz).toBe(150_000_000 - 600_000);
  });
});

describe('Undo of a removed VFO belongs to the stick it was removed from', () => {
  it('refuses to put it back once another stick\'s profile is loaded', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.addVfo(145_600_000, 'nfm'); // B
    const removed = sdrService.removeVfo('B');
    expect(removed).toMatchObject({ profileKey: KEY });
    sdrService.loadProfile({ ...OTHER_STICK });
    const before = JSON.stringify(sdrService.vfos);
    expect(sdrService.reinsertVfo(removed)).toBeNull();
    expect(JSON.stringify(sdrService.vfos)).toBe(before);
  });

  it('a plain Disconnect keeps the Undo: the list is still that stick\'s', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.addVfo(145_600_000, 'nfm');
    const removed = sdrService.removeVfo('B');
    await sdrService.disconnect();
    expect(sdrService.profileKey).toBeNull();
    expect(sdrService.reinsertVfo(removed)).toBe('B');
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A', 'B']);
  });

  it('a Disconnect and then another stick refuses it', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.addVfo(145_600_000, 'nfm');
    const removed = sdrService.removeVfo('B');
    await sdrService.disconnect();
    expect(await sdrService.connect({ ...OTHER_STICK })).toBe(true);
    expect(sdrService.reinsertVfo(removed)).toBeNull();
    expect(sdrService.vfos.map(v => v.id)).toEqual(['A']);
  });

  it('puts it back on the same stick', async () => {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    sdrService.addVfo(145_600_000, 'nfm');
    const removed = sdrService.removeVfo('B');
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
    expect(sdrService.reinsertVfo(removed)).toBe('B');
  });
});
