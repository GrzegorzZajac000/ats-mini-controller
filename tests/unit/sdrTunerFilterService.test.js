// Clean-room implementation of the R8xx IF-filter control, written from a
// specification built on the Rafael Micro R820T2 Register Description, the
// R820T datasheet and the Realtek RTL2832U datasheet. No GPL/LGPL driver
// source was consulted.
//
// The service side of "Measure tuner filter":
// the preflight, exclusive mode (what is stored for later, what is
// refused), the exit and re-apply, disconnect during a run, the schedule,
// and the stored table's life in the stick profiles. A stubbed radio and
// device stand in for the engine.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';

const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

const TABLE = Object.freeze({
  v: 1,
  algo: 1,
  tuner: 'R820T',
  measuredAt: '2026-10-14T12:00:00.000Z',
  calCode: 6,
  fingerprint: { eepromHash: null },
  sampleRate: 2_400_000,
  loHz: 360_000_000,
  gains: { lna: 13, mixer: 12, vga: 8 },
  floorDb: -28,
  openDefault: { lowHz: 560_000, highHz: 6_600_000, lowOpen: false, highOpen: false },
  openDefaultNoExt: { lowHz: 580_000, highHz: 6_550_000, lowOpen: false, highOpen: false },
  configs: [
    { filtBw: 1, filtCode: 4, hpf: 5, lowHz: 3_000_000, highHz: 4_100_000, low1Hz: 3_200_000, high1Hz: 3_900_000, lowOpen: false, highOpen: false, plateauDb: 0, rangeDb: 24 },
    { filtBw: 3, filtCode: 6, hpf: 11, lowHz: 600_000, highHz: 6_600_000, low1Hz: 900_000, high1Hz: 6_300_000, lowOpen: false, highOpen: false, plateauDb: 0, rangeDb: 25 },
  ],
  warnings: [],
});

// The engine as the service sees it while running: pause tokens, a parked
// loop, the setters it re-applies with, and a device that runs a stubbed
// measurement.
function stubRadio({ measure, parked = true, biasT = false, directSampling = false, tunerOk = true } = {}) {
  const log = [];
  const tokens = new Set();
  const device = {
    measureTunerFilter: vi.fn(async opts => {
      log.push(['measure']);
      return measure ? measure(opts) : { status: 'done', table: TABLE };
    }),
    readEeprom: vi.fn(async () => new Uint8Array(256).fill(7)),
    getTuner: () => (tunerOk
      ? { programFilterCodes() {}, constructor: { getInfo: () => ({ name: 'R820T' }) } }
      : { constructor: { getInfo: () => ({ name: 'E4000' }) } }),
    isDirectSamplingActive: () => directSampling,
    getSampleRate: () => radio.sampleRate,
    getTunerBandwidthState: () => null,
    resetBuffer: async () => {},
    getDetailedTransferStats: () => null,
    testAllSampleRates: async () => [],
  };
  const radio = {
    log,
    tokens,
    sampleRate: 2_400_000,
    ppm: 0,
    getDevice: () => device,
    pauseStreaming: () => {
      const token = Symbol('pause');
      tokens.add(token);
      log.push(['pause']);
      return token;
    },
    resumeStreaming: token => {
      if (tokens.delete(token)) log.push(['resume']);
    },
    isStreamPaused: () => tokens.size > 0,
    whenParked: vi.fn(async () => {
      log.push(['parked', parked]);
      return parked;
    }),
    isBiasTeeEnabled: () => biasT,
    setTunerFilterTable: vi.fn(async (table, context) => {
      log.push(['setTunerFilterTable', table ? 'table' : null, context]);
      return { accepted: true, reason: null };
    }),
    setTunerBandwidth: vi.fn(async hz => { log.push(['setTunerBandwidth', hz]); }),
    setSampleRate: vi.fn(async rate => {
      log.push(['setSampleRate', rate]);
      radio.sampleRate = rate;
      return rate;
    }),
    getSampleRate: () => radio.sampleRate,
    setFrequency: vi.fn(async hz => { log.push(['setFrequency', hz]); return hz; }),
    getFrequency: () => 145_500_000,
    setGain: vi.fn(async gain => { log.push(['setGain', gain]); }),
    getGain: () => null,
    setLNAGain: vi.fn(async v => { log.push(['setLNAGain', v]); }),
    setMixerGain: vi.fn(async v => { log.push(['setMixerGain', v]); }),
    setVGAGain: vi.fn(async v => { log.push(['setVGAGain', v]); }),
    setAgcMode: vi.fn(async on => { log.push(['setAgcMode', on]); }),
    setFrequencyCorrection: vi.fn(async ppm => { log.push(['setPpm', ppm]); radio.ppm = ppm; }),
    getFrequencyCorrection: () => radio.ppm,
    setHfUpconverter: vi.fn(async on => { log.push(['setHfUpconverter', on]); return { retuned: false, reason: 'unchanged' }; }),
    setDirectSamplingMethod: vi.fn(async method => { log.push(['setDirectSamplingMethod', method]); }),
    enableBiasTee: vi.fn(async () => { log.push(['enableBiasTee']); }),
    setFFTSize() {},
    isRunning: () => true,
    stop: vi.fn(async () => { log.push(['stop']); }),
  };
  return radio;
}

const HARDWARE = ['setSampleRate', 'setGain', 'setLNAGain', 'setMixerGain', 'setVGAGain', 'setAgcMode', 'setPpm', 'setTunerBandwidth', 'setHfUpconverter', 'setFrequency'];
const hardwareCalls = log => log.filter(([name]) => HARDWARE.includes(name));

const saved = {
  status: sdrService.status,
  radio: sdrService.radio,
  deviceInfo: sdrService.deviceInfo,
  settings: { ...sdrService.settings },
  vfos: sdrService.vfos,
  captureCenterHz: sdrService.captureCenterHz,
  usbTestRunning: sdrService.usbTestRunning,
};

beforeEach(() => {
  sdrService.status = SDR_STATUS.RUNNING;
  sdrService.deviceInfo = { label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T', basicMode: false, biasTForced: null };
  sdrService.captureCenterHz = 145_500_000;
  sdrService.basicMode = false;
  sdrService.settings = { ...sdrService.settings, schedule: [], tunerBandwidth: 0, tunerFilterCal: null, hfMode: 'auto', converterOffsetMhz: 0 };
  sdrService.vfos = [{ ...saved.vfos[0], id: 'A', freqHz: 145_500_000, tuningMode: 'centre' }];
  sdrService.activeVfoId = 'A';
  vi.spyOn(sdrService, 'persistSettings').mockImplementation(() => {});
  vi.spyOn(sdrService, 'rebuildDecimator').mockResolvedValue();
});

afterEach(() => {
  sdrService.exclusive = null;
  sdrService.pendingRecenterHz = null;
  sdrService.status = saved.status;
  sdrService.radio = saved.radio;
  sdrService.deviceInfo = saved.deviceInfo;
  sdrService.settings = { ...saved.settings };
  sdrService.vfos = saved.vfos;
  sdrService.captureCenterHz = saved.captureCenterHz;
  sdrService.usbTestRunning = saved.usbTestRunning;
  sdrService.tunerFilterInfo = null;
  sdrService.recordingEngine.disarmSchedule();
  vi.restoreAllMocks();
});

describe('runTunerFilterMeasurement: preflight', () => {
  const untouched = radio => {
    expect(radio.log.filter(([name]) => ['pause', 'measure'].includes(name))).toEqual([]);
  };

  it('refuses without a running radio', async () => {
    sdrService.status = SDR_STATUS.IDLE;
    sdrService.radio = null;
    expect(await sdrService.runTunerFilterMeasurement()).toEqual({ status: 'failed', code: 'no-radio' });
  });

  it('refuses each condition and stops nothing: recordings, playback and the schedule stay', async () => {
    const stop = vi.spyOn(sdrService.recordingEngine, 'stop');
    const stopPlayback = vi.spyOn(sdrService.recordingEngine, 'stopPlayback');
    const disarm = vi.spyOn(sdrService.recordingEngine, 'disarmSchedule');
    vi.spyOn(sdrService.recordingEngine, 'activeEntryIds').mockReturnValue(['rec-1']);
    const cases = [
      ['unsupported-tuner', () => { sdrService.radio = stubRadio({ tunerOk: false }); }],
      ['unsupported-tuner', () => { sdrService.radio = stubRadio(); sdrService.basicMode = true; }],
      ['direct-sampling', () => { sdrService.basicMode = false; sdrService.radio = stubRadio({ directSampling: true }); }],
      ['bias-t', () => { sdrService.radio = stubRadio({ biasT: true }); }],
      ['busy', () => { sdrService.radio = stubRadio(); sdrService.usbTestRunning = true; }],
      ['schedule', () => {
        sdrService.usbTestRunning = false;
        sdrService.radio = stubRadio();
        const start = new Date(sdrService.recordingEngine.wallNow() + 5 * 60_000).toISOString();
        sdrService.settings = { ...sdrService.settings, schedule: [{ id: 's1', startUtc: start, minutes: 5, freqHz: 1e8, mode: 'nfm' }] };
      }],
    ];
    for (const [code, arrange] of cases) {
      arrange();
      expect(await sdrService.runTunerFilterMeasurement(), code).toEqual({ status: 'failed', code });
      untouched(sdrService.radio);
    }
    expect(stop).not.toHaveBeenCalled();
    expect(stopPlayback).not.toHaveBeenCalled();
    expect(disarm).not.toHaveBeenCalled();
  });

  it('a schedule entry more than 10 minutes out does not stand in the way', async () => {
    sdrService.radio = stubRadio();
    const start = new Date(sdrService.recordingEngine.wallNow() + 11 * 60_000).toISOString();
    sdrService.settings = { ...sdrService.settings, schedule: [{ id: 's2', startUtc: start, minutes: 5, freqHz: 1e8, mode: 'nfm' }] };
    expect((await sdrService.runTunerFilterMeasurement()).status).toBe('done');
  });
});

describe('runTunerFilterMeasurement: enter, run and exit', () => {
  it('an audio + IQ capture is one capture: one stop, one "measuring" toast', async () => {
    sdrService.radio = stubRadio();
    const engine = sdrService.recordingEngine;
    const ids = vi.spyOn(engine, 'activeEntryIds').mockReturnValue(['rec-audio', 'rec-iq']);
    const stop = vi.spyOn(engine, 'stop').mockImplementation(async () => {
      ids.mockReturnValue([]);
      return true;
    });
    const emit = vi.spyOn(eventBus, 'emit');
    expect((await sdrService.runTunerFilterMeasurement()).status).toBe('done');
    expect(stop).toHaveBeenCalledTimes(1);
    expect(emit.mock.calls.filter(([name]) => name === 'sdrRecordingAutoStopped')).toEqual([['sdrRecordingAutoStopped', 'measuring']]);
  });

  it('stops recordings and playback, disarms the schedule, waits for the parked loop, then measures', async () => {
    const radio = stubRadio();
    sdrService.radio = radio;
    vi.spyOn(sdrService.recordingEngine, 'activeEntryIds').mockReturnValue(['rec-1']);
    const stop = vi.spyOn(sdrService.recordingEngine, 'stop').mockResolvedValue(true);
    const stopPlayback = vi.spyOn(sdrService.recordingEngine, 'stopPlayback');
    const disarm = vi.spyOn(sdrService.recordingEngine, 'disarmSchedule');
    const emit = vi.spyOn(eventBus, 'emit');
    const result = await sdrService.runTunerFilterMeasurement();
    expect(result.status).toBe('done');
    expect(stop).toHaveBeenCalledWith('rec-1');
    expect(emit).toHaveBeenCalledWith('sdrRecordingAutoStopped', 'measuring');
    expect(stopPlayback).toHaveBeenCalled();
    expect(disarm).toHaveBeenCalled();
    const names = radio.log.map(([name]) => name);
    expect(names.indexOf('pause')).toBeLessThan(names.indexOf('parked'));
    expect(names.indexOf('parked')).toBeLessThan(names.indexOf('measure'));
    // The token is released and exclusive mode is over.
    expect(radio.tokens.size).toBe(0);
    expect(sdrService.exclusiveKind()).toBe(null);
  });

  it('a loop that does not park in time ends the run as usb, the exit steps done', async () => {
    const radio = stubRadio({ parked: false });
    sdrService.radio = radio;
    const result = await sdrService.runTunerFilterMeasurement();
    expect(result).toMatchObject({ status: 'failed', code: 'usb' });
    expect(radio.getDevice().measureTunerFilter).not.toHaveBeenCalled();
    expect(radio.tokens.size).toBe(0);
    expect(sdrService.exclusiveKind()).toBe(null);
  });

  it('stores a finished table with its EEPROM fingerprint and hands it to the radio', async () => {
    const radio = stubRadio();
    sdrService.radio = radio;
    let passed = null;
    radio.getDevice().measureTunerFilter.mockImplementation(async opts => {
      passed = opts;
      return { status: 'done', table: { ...TABLE, fingerprint: { eepromHash: opts.eepromHash } } };
    });
    const result = await sdrService.runTunerFilterMeasurement();
    expect(result.status).toBe('done');
    expect(passed.eepromHash).toMatch(/^[0-9a-f]{16}$/);
    expect(passed.targetsHz).toContain(500_000);
    expect(passed.targetsHz).toContain(3_600_000); // 2.4 MS/s × 1.5 for Auto
    expect(passed.maxRate).toBe(3_200_000);
    expect(sdrService.settings.tunerFilterCal.fingerprint.eepromHash).toBe(passed.eepromHash);
    expect(radio.setTunerFilterTable).toHaveBeenCalledWith(sdrService.settings.tunerFilterCal, { eepromHash: passed.eepromHash });
    // The snapshot carries a summary, never the table.
    const snap = sdrService.snapshotSettings();
    expect(snap).not.toHaveProperty('tunerFilterCal');
    expect(snap.tunerFilter).toMatchObject({ measured: true, accepted: true, count: 2, narrowestHz: 1_100_000, widestHz: 6_000_000 });
  });

  it('keeps nothing of a failed or cancelled run', async () => {
    const radio = stubRadio({ measure: async () => ({ status: 'failed', code: 'alias' }) });
    sdrService.radio = radio;
    expect(await sdrService.runTunerFilterMeasurement()).toEqual({ status: 'failed', code: 'alias' });
    expect(sdrService.settings.tunerFilterCal).toBe(null);
    radio.getDevice().measureTunerFilter.mockResolvedValueOnce({ status: 'cancelled' });
    expect(await sdrService.runTunerFilterMeasurement()).toEqual({ status: 'cancelled' });
    expect(sdrService.settings.tunerFilterCal).toBe(null);
    expect(radio.setTunerFilterTable).not.toHaveBeenCalled();
  });

  it('stores what the user changes meanwhile and applies it after the run, recentring where it was asked', async () => {
    const radio = stubRadio({
      measure: async () => {
        await sdrService.tune('A', 100_000_000);
        await sdrService.setSampleRate(1_024_000);
        await sdrService.setGainMode('manual');
        await sdrService.setGain(20);
        await sdrService.setStageGain('lna', 5);
        await sdrService.setPpm(3);
        await sdrService.setRtlAgc(true);
        await sdrService.setTunerBandwidth(2_000_000);
        await sdrService.setHfMode('off');
        during = hardwareCalls(radio.log);
        return { status: 'cancelled' };
      },
    });
    let during = null;
    sdrService.radio = radio;
    await sdrService.runTunerFilterMeasurement();
    expect(during).toEqual([]);
    expect(sdrService.settings).toMatchObject({ sampleRate: 1_024_000, gainMode: 'manual', gain: 20, ppm: 3, rtlAgc: true, tunerBandwidth: 2_000_000, hfMode: 'off' });
    const after = hardwareCalls(radio.log);
    expect(after).toContainEqual(['setSampleRate', 1_024_000]);
    expect(after).toContainEqual(['setPpm', 3]);
    expect(after).toContainEqual(['setAgcMode', true]);
    expect(after).toContainEqual(['setGain', 20]);
    expect(after).toContainEqual(['setLNAGain', 5]);
    expect(after).toContainEqual(['setHfUpconverter', false]);
    expect(after).toContainEqual(['setTunerBandwidth', 2_000_000]);
    expect(after.at(-1)).toEqual(['setFrequency', 100_000_000]);
    expect(sdrService.captureCenterHz).toBe(100_000_000);
    expect(sdrService.pendingRecenterHz).toBe(null);
  });

  it('refuses what would touch the stick, and says the USB test is busy', async () => {
    const radio = stubRadio({
      measure: async () => {
        outcomes.biasT = await sdrService.setBiasT(true);
        outcomes.record = await sdrService.startRecording();
        // A file does not open over the measurement either.
        outcomes.file = await sdrService.openIqFile({ container: 'raw', name: 'x.cu8', sampleFormat: 'cu8', sampleRate: 1_024_000, centreHz: 100_000_000, data: {} });
        outcomes.usb = await sdrService.runUsbTest({});
        outcomes.eeprom = await sdrService.readEepromDump().then(() => 'read', e => e.message);
        outcomes.forget = sdrService.forgetTunerFilterMeasurement();
        outcomes.again = await sdrService.runTunerFilterMeasurement();
        outcomes.kind = sdrService.exclusiveKind();
        return { status: 'cancelled' };
      },
    });
    const outcomes = {};
    sdrService.radio = radio;
    await sdrService.runTunerFilterMeasurement();
    expect(outcomes).toEqual({
      biasT: false,
      record: { ok: false, reason: 'busy' },
      file: { ok: false, reason: 'busy' },
      usb: null,
      eeprom: 'busy',
      forget: false,
      again: { status: 'failed', code: 'busy' },
      kind: 'filter-measure',
    });
    expect(radio.enableBiasTee).not.toHaveBeenCalled();
  });

  it('disconnect during a run cancels it, waits for its restore, then stops the radio', async () => {
    const radio = stubRadio({
      measure: async ({ cancelled }) => {
        while (!cancelled()) await tick(1);
        radio.log.push(['restored']);
        return { status: 'cancelled' };
      },
    });
    sdrService.radio = radio;
    const run = sdrService.runTunerFilterMeasurement();
    await vi.waitFor(() => expect(radio.log.some(([name]) => name === 'measure')).toBe(true));
    await sdrService.disconnect();
    expect(await run).toEqual({ status: 'cancelled' });
    const names = radio.log.map(([name]) => name);
    expect(names.indexOf('restored')).toBeLessThan(names.indexOf('stop'));
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
  });

  it('re-arms the schedule after the run: an entry whose window opened meanwhile fires next', async () => {
    let now = Date.parse('2026-10-14T12:00:00Z');
    vi.spyOn(sdrService.recordingEngine, 'wallNow').mockImplementation(() => now);
    const fire = vi.spyOn(sdrService, 'fireScheduleEntry').mockResolvedValue();
    const disarm = vi.spyOn(sdrService.recordingEngine, 'disarmSchedule');
    const entry = { id: 's3', startUtc: new Date(now + 11 * 60_000).toISOString(), minutes: 5, freqHz: 1e8, mode: 'nfm' };
    sdrService.settings = { ...sdrService.settings, schedule: [entry] };
    sdrService.radio = stubRadio({
      measure: async () => {
        now += 12 * 60_000;
        sdrService.rearmSchedule();
        await tick(5);
        firedDuring = fire.mock.calls.length;
        return { status: 'cancelled' };
      },
    });
    let firedDuring = null;
    await sdrService.runTunerFilterMeasurement();
    expect(disarm).toHaveBeenCalled();
    expect(firedDuring).toBe(0);
    await tick(5);
    expect(fire).toHaveBeenCalledWith(expect.objectContaining({ id: 's3' }));
  });

  it('cancelTunerFilterMeasurement and the caller’s aborted() both reach the device’s cancelled()', async () => {
    const seen = [];
    const radio = stubRadio({
      measure: async ({ cancelled }) => {
        seen.push(cancelled());
        sdrService.cancelTunerFilterMeasurement();
        seen.push(cancelled());
        return { status: 'cancelled' };
      },
    });
    sdrService.radio = radio;
    await sdrService.runTunerFilterMeasurement();
    let gone = false;
    radio.getDevice().measureTunerFilter.mockImplementation(async ({ cancelled }) => {
      seen.push(cancelled());
      gone = true;
      seen.push(cancelled());
      return { status: 'cancelled' };
    });
    await sdrService.runTunerFilterMeasurement({ aborted: () => gone });
    expect(seen).toEqual([false, true, false, true]);
  });
});

describe('the stored table and the stick profiles', () => {
  const STICK_A = { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'FILTER-A' };
  const STICK_B = { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'FILTER-B' };
  const key = s => `${s.vendorId}:${s.productId}:${s.serialNumber}`;

  beforeEach(() => {
    sdrService.persistSettings.mockRestore();
    vi.spyOn(sdrService, 'flushSettings').mockImplementation(() => {});
  });
  afterEach(() => {
    delete sdrService.profiles.sticks[key(STICK_A)];
    delete sdrService.profiles.sticks[key(STICK_B)];
    sdrService.profileKey = null;
  });

  it('starts with no table, keeps a valid one, drops a damaged one and a bad bandwidth', () => {
    sdrService.loadProfile(STICK_B);
    expect(sdrService.settings.tunerFilterCal).toBe(null);
    sdrService.profiles.sticks[key(STICK_A)] = { tunerFilterCal: { ...TABLE, configs: [...TABLE.configs, { filtBw: 9 }] }, tunerBandwidth: 1_234_567 };
    sdrService.loadProfile(STICK_A);
    expect(sdrService.settings.tunerFilterCal.configs).toHaveLength(2);
    expect(sdrService.settings.tunerBandwidth).toBe(0);
    sdrService.profiles.sticks[key(STICK_A)] = { tunerFilterCal: { ...TABLE, tuner: 'nope' } };
    sdrService.loadProfile(STICK_A);
    expect(sdrService.settings.tunerFilterCal).toBe(null);
  });

  it('keeps a table of an unknown version unchanged through a load and a persist', () => {
    const future = { v: 2, algo: 7, something: { nested: [1, 2, 3] } };
    sdrService.profiles.sticks[key(STICK_A)] = { tunerFilterCal: future };
    sdrService.loadProfile(STICK_A);
    expect(sdrService.settings.tunerFilterCal).toEqual(future);
    sdrService.persistSettings();
    expect(sdrService.profiles.sticks[key(STICK_A)].tunerFilterCal).toEqual(future);
    expect(sdrService.snapshotSettings().tunerFilter).toMatchObject({ measured: true, accepted: false, reason: 'version' });
  });

  it('never shows one stick’s table under another', () => {
    sdrService.profiles.sticks[key(STICK_A)] = { tunerFilterCal: TABLE };
    sdrService.loadProfile(STICK_A);
    expect(sdrService.settings.tunerFilterCal).not.toBe(null);
    sdrService.loadProfile(STICK_B);
    expect(sdrService.settings.tunerFilterCal).toBe(null);
    sdrService.persistSettings();
    expect(sdrService.profiles.sticks[key(STICK_B)].tunerFilterCal).toBe(null);
    expect(sdrService.profiles.sticks[key(STICK_A)].tunerFilterCal.tuner).toBe('R820T');
  });

  it('on connect a table the tuner rejects resets a manual width to Auto, with the reason kept', async () => {
    sdrService.profiles.sticks[key(STICK_A)] = { tunerFilterCal: TABLE, tunerBandwidth: 2_000_000 };
    sdrService.loadProfile(STICK_A);
    const radio = stubRadio();
    radio.setTunerFilterTable.mockResolvedValue({ accepted: false, reason: 'calibration' });
    sdrService.radio = radio;
    await sdrService.applyStoredFilterTable(radio);
    expect(radio.setTunerFilterTable).toHaveBeenCalledWith(TABLE, { eepromHash: expect.stringMatching(/^[0-9a-f]{16}$/) });
    expect(sdrService.settings.tunerBandwidth).toBe(0);
    expect(radio.setTunerBandwidth).toHaveBeenCalledWith(0);
    expect(sdrService.snapshotSettings().tunerFilter).toMatchObject({ measured: true, accepted: false, reason: 'calibration' });
  });

  it('a tuner-bandwidth-reset warning from the radio puts the setting back to Auto', () => {
    sdrService.settings.tunerBandwidth = 3_000_000;
    sdrService.handleRadioEvent({ type: 'warning', code: 'tuner-bandwidth-reset' });
    expect(sdrService.settings.tunerBandwidth).toBe(0);
  });

  it('describes the options from the stored table while not connected, treated as accepted', () => {
    sdrService.profiles.sticks[key(STICK_A)] = { tunerFilterCal: TABLE, tunerBandwidth: 1_000_000, sampleRate: 2_400_000 };
    sdrService.loadProfile(STICK_A);
    sdrService.status = SDR_STATUS.IDLE;
    sdrService.radio = null;
    const snap = sdrService.snapshotSettings();
    expect(snap.tunerFilter).toMatchObject({ measured: true, accepted: true });
    expect(snap.tunerBandwidthOptions.find(o => o.hz === 1_000_000)).toMatchObject({ enabled: true, effectiveWidthHz: 1_100_000 });
    expect(snap.tunerBandwidthState).toBe(null);
    expect(snap.exclusive).toBe(null);
  });

  it('forgets the table: back to Auto and no table on the radio', async () => {
    sdrService.profiles.sticks[key(STICK_A)] = { tunerFilterCal: TABLE, tunerBandwidth: 2_000_000 };
    sdrService.loadProfile(STICK_A);
    const radio = stubRadio();
    sdrService.radio = radio;
    sdrService.status = SDR_STATUS.RUNNING;
    expect(sdrService.forgetTunerFilterMeasurement()).toBe(true);
    await tick();
    expect(sdrService.settings.tunerFilterCal).toBe(null);
    expect(sdrService.settings.tunerBandwidth).toBe(0);
    expect(radio.setTunerFilterTable).toHaveBeenCalledWith(null, {});
    expect(radio.setTunerBandwidth).toHaveBeenCalledWith(0);
    expect(sdrService.profiles.sticks[key(STICK_A)].tunerFilterCal).toBe(null);
  });
});

describe('teardown bound, verdicts, refusals and the shared re-apply', () => {
  it('lets go of a run that outlives the teardown bound, and its late exit touches nothing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let finishRun;
      const radio = stubRadio({ measure: () => new Promise(resolve => { finishRun = resolve; }) });
      sdrService.radio = radio;
      const run = sdrService.runTunerFilterMeasurement();
      await vi.waitFor(() => expect(radio.getDevice().measureTunerFilter).toHaveBeenCalled());
      const teardown = sdrService.teardownRadio();
      await vi.advanceTimersByTimeAsync(5000);
      await teardown;
      expect(sdrService.exclusive).toBe(null);
      expect(radio.stop).toHaveBeenCalled();
      // A new session's exclusive mode survives the old run's late exit.
      const mine = { kind: 'filter-measure', cancel: false, done: Promise.resolve(), reapplying: false };
      sdrService.exclusive = mine;
      finishRun({ status: 'done', table: TABLE });
      await run;
      expect(sdrService.exclusive).toBe(mine);
      // A detached run stores nothing.
      expect(sdrService.settings.tunerFilterCal).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the manual width when the stick takes no table at all (basic mode)', async () => {
    sdrService.settings = { ...sdrService.settings, tunerFilterCal: TABLE, tunerBandwidth: 2_000_000 };
    const radio = stubRadio();
    radio.setTunerFilterTable.mockResolvedValue({ accepted: false, reason: 'unsupported' });
    await sdrService.applyStoredFilterTable(radio);
    expect(sdrService.settings.tunerBandwidth).toBe(2_000_000);
    expect(radio.setTunerBandwidth).not.toHaveBeenCalled();
  });

  it('refuses an IQ recording’s playback like the other refusals', async () => {
    const radio = stubRadio({
      measure: async () => {
        sdrService.recordings = [{ id: 'rec-iq', kind: 'iq', status: 'done' }];
        refused = sdrService.playRecording('rec-iq');
        return { status: 'cancelled' };
      },
    });
    let refused = null;
    sdrService.radio = radio;
    await sdrService.runTunerFilterMeasurement();
    expect(refused).toEqual({ ok: false, reason: 'busy' });
    sdrService.recordings = [];
  });

  it('re-applies through the helper connect uses, and moves a centre the HF path no longer reaches', async () => {
    const helper = vi.spyOn(sdrService, 'applyReceiverSettings');
    const emit = vi.spyOn(eventBus, 'emit');
    sdrService.deviceInfo = { ...sdrService.deviceInfo, tuner: 'R820T' };
    const radio = stubRadio({
      measure: async () => {
        // Tuned to HF, then HF switched off: 7.1 MHz is below the floor.
        await sdrService.tune('A', 7_100_000);
        await sdrService.setHfMode('off');
        return { status: 'cancelled' };
      },
    });
    sdrService.radio = radio;
    await sdrService.runTunerFilterMeasurement();
    expect(helper).toHaveBeenCalledWith(radio, expect.objectContaining({ reapply: true, centreHz: 24_000_000 }));
    expect(radio.log.filter(([name]) => name === 'setFrequency').at(-1)).toEqual(['setFrequency', 24_000_000]);
    expect(emit).toHaveBeenCalledWith('sdrHfRecentred', { centerHz: 24_000_000 });
  });
});

// Analytics: `filter_measurement` goes on the bus only when a run finished
// ('done'); a refusal, a failure and a cancel say nothing.
describe('the filter-measurement feature word (analytics)', () => {
  it('a finished run says it once; refused, failed and cancelled runs say nothing', async () => {
    const seen = [];
    const handler = name => seen.push(name);
    eventBus.on('sdrFeature', handler);
    try {
      sdrService.status = SDR_STATUS.IDLE;
      sdrService.radio = null;
      expect(await sdrService.runTunerFilterMeasurement()).toEqual({ status: 'failed', code: 'no-radio' });
      sdrService.status = SDR_STATUS.RUNNING;
      sdrService.radio = stubRadio({ biasT: true });
      expect(await sdrService.runTunerFilterMeasurement()).toEqual({ status: 'failed', code: 'bias-t' });
      sdrService.radio = stubRadio({ measure: async () => ({ status: 'cancelled' }) });
      expect(await sdrService.runTunerFilterMeasurement()).toEqual({ status: 'cancelled' });
      sdrService.radio = stubRadio({ measure: async () => ({ status: 'failed', code: 'interference' }) });
      expect((await sdrService.runTunerFilterMeasurement()).status).toBe('failed');
      expect(seen).toEqual([]);
      sdrService.radio = stubRadio();
      expect((await sdrService.runTunerFilterMeasurement()).status).toBe('done');
      expect(seen).toEqual(['filter_measurement']);
    } finally {
      eventBus.off('sdrFeature', handler);
    }
  });
});
