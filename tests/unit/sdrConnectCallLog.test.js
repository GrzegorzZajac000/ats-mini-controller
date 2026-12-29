// App code (not a port). The connect sequence as a call log: every status
// transition, every SDR event and every call that reaches the engine's
// Radio, in order, for each way a connect goes. Written and recorded against
// the service BEFORE the driver catalog (it built `new Radio` itself and spoke the RTL
// names to it) and kept unchanged after it (it builds the source through
// the driver catalog, the RtlSdrSource over the same Radio): a rerouting
// that adds, drops or reorders one call shows up here as a diff.
//
// The Radio is the service tests' fake (tests/unit/helpers/fakeSdrRadio.js),
// extended to keep the state a real one keeps (ppm, the RTL AGC, the tuner)
// and to log every setter it is handed. Only what reaches it is logged: the
// RtlSdrSource's own methods (setStageGain, applySetting…) are the
// subclass's and map onto these, which is the point.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { DirectSampling } from '@/sdr/usb/constants.js';

// 1.8 MS/s is the default sample rate. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


const ctl = vi.hoisted(() => ({
  log: [],
  tuner: 'R828D',
  startError: null,
  startHook: null,
  stopGate: null,
  failing: new Set(),
  filterVerdict: { accepted: true, reason: null },
  picker: null,
}));

vi.mock('@/sdr/radio/radio.js', async () => {
  const fake = await import('./helpers/fakeSdrRadio.js');
  const label = value => (value && typeof value === 'object' && 'vendorId' in value ? `usb:${value.serialNumber}` : value);
  class Radio extends fake.Radio {
    constructor(options) {
      super(options);
      ctl.log.push(['new Radio', { ...options }]);
      this.ppm = 0;
      this.agc = false;
    }

    getDevice() {
      const radio = this;
      const name = ctl.tuner;
      return {
        getTuner: () => (name ? {
          constructor: { getInfo: () => ({ name }) },
          getLNAGain: () => 4,
          getMixerGain: () => 5,
          getVGAGain: () => 6,
        } : null),
        getDetailedTransferStats: () => radio.stats,
        readEeprom: async () => new Uint8Array(256).fill(9),
        getSampleRate: () => radio.sampleRate,
      };
    }

    getFrequencyCorrection() { return this.ppm; }

    isAgcModeEnabled() { return this.agc; }
  }
  const proto = fake.Radio.prototype;
  const impl = {
    async start(device) {
      if (ctl.startHook) await ctl.startHook(this);
      if (ctl.startError) throw ctl.startError;
      return proto.start.call(this, device);
    },
    async stop() {
      if (ctl.stopGate) await ctl.stopGate;
      return proto.stop.call(this);
    },
    async setFrequencyCorrection(ppm) { this.ppm = ppm; },
    async setAgcMode(on) { this.agc = on; },
    async setTunerFilterTable() { return ctl.filterVerdict; },
    async setGain() {},
    async enableBiasTee() {},
  };
  const NAMES = [
    'start', 'stop', 'setSpectrumEnabled', 'setFrequency', 'setSampleRate', 'setGain',
    'setFrequencyCorrection', 'setAgcMode', 'setLNAGain', 'setMixerGain', 'setVGAGain',
    'setHfUpconverter', 'setDirectSamplingMethod', 'setTunerBandwidth', 'setTunerFilterTable',
    'enableBiasTee', 'pauseStreaming', 'resumeStreaming', 'setFFTSize',
  ];
  for (const name of NAMES) {
    const base = impl[name] ?? proto[name];
    Radio.prototype[name] = async function logged(...args) {
      ctl.log.push([name, ...args.map(label)]);
      if (ctl.failing.has(name)) throw Object.assign(new Error(`${name} failed`), { type: 'UsbTransferError' });
      return base.apply(this, args);
    };
  }
  // pauseStreaming returns a token synchronously in the real Radio.
  Radio.prototype.pauseStreaming = function pauseStreaming() {
    ctl.log.push(['pauseStreaming']);
    return Symbol('pause');
  };
  Radio.prototype.resumeStreaming = function resumeStreaming() {
    ctl.log.push(['resumeStreaming']);
  };
  return { Radio, radios: fake.radios };
});
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: {
    requestDevice: async () => {
      ctl.log.push(['requestDevice']);
      if (!ctl.picker) throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' });
      return ctl.picker();
    },
  },
}));

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
const config = (await import('@/const/config.js')).default;

const V4 = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'V4', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const CLASSIC = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'CL', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });
const keyOf = stick => `${stick.vendorId}:${stick.productId}:${stick.serialNumber}`;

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

// The SDR events, as they go out. Timer-driven ones (the 2 Hz health poll,
// the display frames) are left out: their count depends on the clock.
const TIMED = new Set(['sdrHealth', 'sdrSpectrum', 'sdrDbRange', 'sdrAudioSpectrum']);
function describeEmit(name, payload) {
  if (name === 'sdrStatus') return ['sdrStatus', payload.status, payload.error?.code ?? null];
  if (name === 'sdrHfRecentred') return ['sdrHfRecentred', payload.centerHz];
  if (name === 'sdrRecordingAutoStopped') return [name, payload];
  return [name];
}

const realEmit = eventBus.emit;
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await new Promise(resolve => { setTimeout(resolve, 0); });
};

const FIRST_VFOS = JSON.stringify(sdrService.vfos);
const FIRST_ACTIVE = sdrService.activeVfoId;
const FIRST_LAST_KEY = sdrService.lastProfileKey;

beforeEach(() => {
  ctl.log.length = 0;
  ctl.tuner = 'R828D';
  ctl.startError = null;
  ctl.startHook = null;
  ctl.stopGate = null;
  ctl.failing.clear();
  ctl.filterVerdict = { accepted: true, reason: null };
  ctl.picker = null;
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  localStorage.removeItem(config.sdr.pairedStorageKey);
  sdrService.profiles.sticks = {};
  // Every case is the first stick of the session: another stick before it
  // would clear the scan hits and activity first (one more event).
  sdrService.lastProfileKey = null;
  vi.spyOn(sdrService, 'ensureAudio').mockImplementation(async () => { ctl.log.push(['ensureAudio']); });
  vi.spyOn(eventBus, 'emit').mockImplementation(function emit(name, payload) {
    if (typeof name === 'string' && name.startsWith('sdr') && !TIMED.has(name)) ctl.log.push(describeEmit(name, payload));
    return realEmit.call(this, name, payload);
  });
});
afterEach(async () => {
  ctl.startHook = null;
  ctl.stopGate = null;
  ctl.failing.clear();
  vi.restoreAllMocks();
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.recordingEngine.disarmSchedule();
  sdrService.vfos = JSON.parse(FIRST_VFOS);
  sdrService.activeVfoId = FIRST_ACTIVE;
  sdrService.lastProfileKey = FIRST_LAST_KEY;
  delete navigator.usb;
  delete navigator.platform;
  localStorage.removeItem(config.sdr.pairedStorageKey);
});

const seed = (stick, profile) => {
  sdrService.profiles.sticks[keyOf(stick)] = profile;
};
const take = () => {
  const out = ctl.log.map(entry => entry.map(v => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v)));
  ctl.log.length = 0;
  return out;
};
// The literal logs below were recorded on the service before the driver catalog.
const expectLog = (name, expected) => expect(take(), name).toEqual(expected);

const MANUAL = Object.freeze({ gainMode: 'manual', gain: 20.7, stageGain: { lna: 3, mixer: 4, vga: 5 }, ppm: 2, rtlAgc: true, tunerBandwidth: 1_500_000 });

describe('the connect call log (recorded before the rerouting)', () => {
  it('a Blog V4, manual gain, a stored ppm, RTL AGC and tuner width: IDLE → STARTING → RUNNING', async () => {
    seed(V4, { ...MANUAL, hfMode: 'auto' });
    expect(await sdrService.connect({ ...V4 })).toBe(true);
    expectLog('fullV4', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: 20.7, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setFrequencyCorrection', 2],
      ['setAgcMode', true],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['setTunerBandwidth', 1_500_000],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['setLNAGain', 3],
      ['setMixerGain', 4],
      ['setVGAGain', 5],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
    expect(sdrService.deviceInfo).toMatchObject({ label: 'Blog V4', tuner: 'R828D', basicMode: false });
    expect(sdrService.radio).toBe(radios.at(-1));
    // The paired entry names the tuner the open found.
    const [paired] = JSON.parse(localStorage.getItem(config.sdr.pairedStorageKey)).sticks;
    expect(paired).toMatchObject({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'V4', label: 'Blog V4', tuner: 'R828D' });
  });

  it('a classic stick on HF auto, its VFO at 7.1 MHz: direct sampling on the Q branch before start', async () => {
    ctl.tuner = 'R820T';
    seed(CLASSIC, { hfMode: 'auto', vfos: [{ freqHz: 7_100_000, mode: 'am' }] });
    expect(await sdrService.connect({ ...CLASSIC })).toBe(true);
    expectLog('classicHf', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 6_500_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 2],
      ['start', 'usb:CL', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
    expect(sdrService.captureCenterHz).toBe(6_500_000);
  });

  it('HF off with the VFO at 7.1 MHz: the capture starts on the floor and says so', async () => {
    ctl.tuner = 'R820T';
    seed(CLASSIC, { hfMode: 'off', vfos: [{ freqHz: 7_100_000, mode: 'am' }] });
    expect(await sdrService.connect({ ...CLASSIC })).toBe(true);
    expectLog('hfOffRecentred', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 24_000_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', false],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:CL', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
      ['sdrHfRecentred', 24_000_000],
    ]);
    expect(sdrService.captureCenterHz).toBe(24_000_000);
  });

  it('a stored filter table the tuner rejects: the manual width goes back to Auto', async () => {
    ctl.tuner = 'R820T';
    ctl.filterVerdict = { accepted: false, reason: 'calibration' };
    seed(CLASSIC, { tunerBandwidth: 1_500_000, tunerFilterCal: TABLE });
    expect(await sdrService.connect({ ...CLASSIC })).toBe(true);
    expectLog('filterTableRejected', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 2],
      ['setTunerBandwidth', 1_500_000],
      ['start', 'usb:CL', { basicMode: false }],
      ['sdrSettings'],
      ['setTunerFilterTable', TABLE, { eepromHash: '869806598bb4152d' }],
      ['setTunerBandwidth', 0],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
    expect(sdrService.settings.tunerBandwidth).toBe(0);
  });

  // A deliberate extension (recorded on the earlier
  // service and unchanged on the current one): manual gain AND a stored
  // filter table, so the stage gains going in after start and the table
  // after them is pinned (a swap of the two would show here).
  it('manual gain with a stored filter table: the stage gains after start, then the table', async () => {
    ctl.tuner = 'R820T';
    seed(CLASSIC, { ...MANUAL, tunerFilterCal: TABLE });
    expect(await sdrService.connect({ ...CLASSIC })).toBe(true);
    expectLog('manualWithTable', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: 20.7, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setFrequencyCorrection', 2],
      ['setAgcMode', true],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 2],
      ['setTunerBandwidth', 1_500_000],
      ['start', 'usb:CL', { basicMode: false }],
      ['sdrSettings'],
      ['setLNAGain', 3],
      ['setMixerGain', 4],
      ['setVGAGain', 5],
      ['setTunerFilterTable', TABLE, { eepromHash: '869806598bb4152d' }],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
    // Accepted: the manual width stays.
    expect(sdrService.settings.tunerBandwidth).toBe(1_500_000);
  });

  it('the picker: a stick chosen there opens like a paired one', async () => {
    ctl.picker = async () => ({ ...V4 });
    expect(await sdrService.connect(null)).toBe(true);
    expectLog('picker', [
      ['sdrStatus', 'starting', null],
      ['requestDevice'],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
  });

  it('basic mode (unknown tuner): opened without tuning or gain', async () => {
    ctl.tuner = null;
    seed(CLASSIC, { ...MANUAL });
    expect(await sdrService.connect({ ...CLASSIC }, { basicMode: true })).toBe(true);
    expectLog('basicMode', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: 20.7, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setFrequencyCorrection', 2],
      ['setAgcMode', true],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 2],
      ['setTunerBandwidth', 1_500_000],
      ['start', 'usb:CL', { basicMode: true }],
      ['sdrSettings'],
      ['setLNAGain', 3],
      ['setMixerGain', 4],
      ['setVGAGain', 5],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
    expect(sdrService.basicMode).toBe(true);
    expect(sdrService.deviceInfo).toMatchObject({ tuner: null, basicMode: true });
  });

  it('an unknown tuner without basic mode: the open refuses it, unknown-tuner', async () => {
    ctl.tuner = null;
    ctl.startError = Object.assign(new Error('Unsupported tuner'), { type: 'UnsupportedDevice' });
    expect(await sdrService.connect({ ...CLASSIC })).toBe(false);
    expectLog('unknownTuner', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 2],
      ['start', 'usb:CL', { basicMode: false }],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'error', 'unknown-tuner'],
    ]);
    expect(sdrService.error.code).toBe('unknown-tuner');
  });

  it('the picker dismissed: back to IDLE, silently', async () => {
    expect(await sdrService.connect(null)).toBe(false);
    expectLog('pickerCancel', [
      ['sdrStatus', 'starting', null],
      ['requestDevice'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'idle', null],
    ]);
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
  });

  it('Disconnect while the picker is open: the stick chosen after it is released, IDLE', async () => {
    const pick = deferred();
    ctl.picker = () => pick.promise;
    const connecting = sdrService.connect(null);
    await settle();
    const disconnecting = sdrService.disconnect();
    pick.resolve({ ...V4 });
    expect(await connecting).toBe(false);
    await disconnecting;
    expectLog('disconnectDuringPicker', [
      ['sdrStatus', 'starting', null],
      ['requestDevice'],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'idle', null],
    ]);
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
  });

  it('Disconnect while the stick opens: released, IDLE, no error', async () => {
    const open = deferred();
    ctl.startHook = () => open.promise;
    const connecting = sdrService.connect({ ...V4 });
    await settle();
    const disconnecting = sdrService.disconnect();
    open.resolve();
    expect(await connecting).toBe(false);
    await disconnecting;
    expectLog('disconnectDuringOpen', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'idle', null],
    ]);
    expect(sdrService.status).toBe(SDR_STATUS.IDLE);
    expect(sdrService.error).toBeNull();
  });

  it('the open fails on Linux: the busy-driver advice', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Linux x86_64', configurable: true });
    ctl.startError = Object.assign(new Error('claimInterface failed'), { type: 'UsbTransferError' });
    expect(await sdrService.connect({ ...V4 })).toBe(false);
    expectLog('openFailsLinux', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'error', 'linux-busy'],
    ]);
    expect(sdrService.error.code).toBe('linux-busy');
  });

  it('the open fails on Windows: the WinUSB advice', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    ctl.startError = Object.assign(new Error('open failed'), { type: 'UsbTransferError' });
    expect(await sdrService.connect({ ...V4 })).toBe(false);
    expectLog('openFailsWindows', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'error', 'winusb'],
    ]);
    expect(sdrService.error.code).toBe('winusb');
  });

  it('a stage gain write the stick refuses after start: a plain transfer error, no advice, the stick released', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    seed(V4, { ...MANUAL });
    ctl.failing.add('setMixerGain');
    expect(await sdrService.connect({ ...V4 })).toBe(false);
    expectLog('failsAfterStart', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: 20.7, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setFrequencyCorrection', 2],
      ['setAgcMode', true],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['setTunerBandwidth', 1_500_000],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['setLNAGain', 3],
      ['setMixerGain', 4],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'error', 'transfer'],
    ]);
    expect(sdrService.error.code).toBe('transfer');
    expect(sdrService.radio).toBeNull();
  });

  it('a stream error while STARTING (connectLoss): the connect fails as a transfer error, even on Windows', async () => {
    Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
    ctl.startHook = radio => {
      radio.emit({ type: 'error', error: Object.assign(new Error('transfer died'), { type: 'UsbTransferError' }) });
    };
    expect(await sdrService.connect({ ...V4 })).toBe(false);
    expectLog('errorWhileStarting', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'error', 'transfer'],
    ]);
    expect(sdrService.error).toMatchObject({ code: 'transfer', detail: 'transfer died' });
  });

  it('the stream stops while STARTING: the same', async () => {
    ctl.startHook = radio => { radio.emit({ type: 'stopped' }); };
    expect(await sdrService.connect({ ...V4 })).toBe(false);
    expectLog('stoppedWhileStarting', [
      ['sdrStatus', 'starting', null],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['stop'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrStatus', 'error', 'transfer'],
    ]);
    expect(sdrService.error.code).toBe('transfer');
  });

  it('a rate change while running', async () => {
    expect(await sdrService.connect({ ...V4 })).toBe(true);
    take();
    expect(await sdrService.setSampleRate(1_024_000)).toBe(true);
    expectLog('rateChange', [
      ['setSampleRate', 1_024_000],
      ['sdrSettings'],
    ]);
    expect(sdrService.settings.sampleRate).toBe(1_024_000);
  });

  it('a lost stick, then Reconnect: the stream loss, the reopen without the picker', async () => {
    navigator.usb.getDevices = async () => [{ ...V4 }];
    expect(await sdrService.connect({ ...V4 })).toBe(true);
    take();
    radios.at(-1).emit({ type: 'error', error: Object.assign(new Error('unplugged'), { type: 'UsbTransferError' }) });
    await settle();
    expect(sdrService.error.code).toBe('lost');
    expectLog('lost', [
      ['sdrStatus', 'error', 'lost'],
      ['sdrLevels'],
      ['stop'],
      ['sdrSettings'],
    ]);
    expect(await sdrService.reconnectLost()).toEqual({ ok: true });
    expectLog('reconnectLost', [
      ['sdrStatus', 'starting', null],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
  });

  it('a lost basic-mode stick reopens in basic mode', async () => {
    ctl.tuner = null;
    navigator.usb.getDevices = async () => [{ ...CLASSIC }];
    expect(await sdrService.connect({ ...CLASSIC }, { basicMode: true })).toBe(true);
    radios.at(-1).emit({ type: 'error', error: new Error('unplugged') });
    await settle();
    take();
    expect(await sdrService.reconnectLost()).toEqual({ ok: true });
    expectLog('reconnectLostBasic', [
      ['sdrStatus', 'starting', null],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 2],
      ['start', 'usb:CL', { basicMode: true }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
    expect(sdrService.basicMode).toBe(true);
  });

  it('a connect while the lost stream still finalises waits for it (streamLoss)', async () => {
    expect(await sdrService.connect({ ...V4 })).toBe(true);
    const gate = deferred();
    ctl.stopGate = gate.promise;
    take();
    radios.at(-1).emit({ type: 'error', error: new Error('unplugged') });
    const reconnecting = sdrService.connect({ ...V4 });
    await settle();
    ctl.stopGate = null;
    gate.resolve();
    expect(await reconnecting).toBe(true);
    expectLog('connectDuringLoss', [
      ['sdrStatus', 'error', 'lost'],
      ['sdrLevels'],
      ['stop'],
      ['sdrStatus', 'starting', null],
      ['sdrSettings'],
      ['sdrRds'],
      ['sdrSettings'],
      ['sdrVfos'],
      ['sdrSettings'],
      ['new Radio', { sampleRate: 2_400_000, frequency: 144_900_000, gain: null, fftSize: 8192 }],
      ['setSpectrumEnabled', false],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', 0],
      ['start', 'usb:V4', { basicMode: false }],
      ['sdrSettings'],
      ['ensureAudio'],
      ['sdrStatus', 'running', null],
      ['sdrSettings'],
    ]);
  });

  it('the Radio stays the one module path: DirectSampling values the log reads', () => {
    expect(DirectSampling).toEqual({ Off: 0, I: 1, Q: 2 });
  });
});
