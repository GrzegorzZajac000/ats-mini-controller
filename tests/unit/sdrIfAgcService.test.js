// App code (not a port).
//
// The service holds the source's software IF gain loop while a measurement needs a fixed gain: a hopping scan sweep (its
// windows must compare), the tuner filter measurement and the USB test.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));
vi.setConfig({ testTimeout: 30_000 });

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'IFAGC', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const BLOCK = 16_384;
const tick = (ms = 0) => new Promise(resolve => setTimeout(resolve, ms));

function noiseBlock() {
  const I = new Float32Array(BLOCK);
  const Q = new Float32Array(BLOCK);
  for (let i = 0; i < BLOCK; i++) {
    I[i] = Math.sin(i * 0.731) * 0.01;
    Q[i] = Math.cos(i * 0.417) * 0.01;
  }
  return { type: 'samples', I, Q };
}

const holdLog = radio => radio.holdGainLoop.mock.calls.map(([reason, held]) => `${reason}:${held}`);
const lastHold = (radio, reason) => radio.holdGainLoop.mock.calls.filter(([r]) => r === reason).at(-1)?.[1];

describe('a scan holds the IF loop for its whole run', () => {
  beforeEach(() => {
    radios.length = 0;
    Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
    vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  });
  afterEach(async () => {
    sdrService.stopScan();
    await sdrService.disconnect();
    sdrService.scanTail = null;
    sdrService.scanEnding = null;
    sdrService.pendingScanHop = null;
    sdrService.profiles.sticks = {};
    sdrService.scanEngine.clearHits();
    delete navigator.usb;
    vi.restoreAllMocks();
  });

  async function connect() {
    expect(await sdrService.connect({ ...STICK })).toBe(true);
    await sdrService.recenter(145_500_000);
    sdrService.radio.holdGainLoop = vi.fn(() => true);
    return sdrService.radio;
  }

  async function scanWith(range) {
    const radio = await connect();
    for (const [key, value] of Object.entries({ source: 'range', ...range })) sdrService.setScannerOption(key, value);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    return radio;
  }

  async function streamFor(radio, blocks) {
    for (let i = 0; i < blocks; i++) {
      radio.emit(noiseBlock());
      await tick();
    }
  }

  it.each([
    ['hopping', { fromHz: 144_000_000, toHz: 148_000_000, stepHz: 12_500 }, true],
    ['one-window', { fromHz: 144_606_250, toHz: 146_393_750, stepHz: 12_500 }, false],
  ])('a %s scan: held from Start, through sweeps and holds, released once at its end', async (_name, range, hops) => {
    const radio = await scanWith(range);
    expect(sdrService.scan).toMatchObject({ hops });
    expect(lastHold(radio, 'scan')).toBe(true);
    await streamFor(radio, 20);
    // Sweeping or holding on a hit: still held.
    expect(['sweeping', 'holding']).toContain(sdrService.scan.state);
    expect(holdLog(radio)).not.toContain('scan:false');
    sdrService.stopScan();
    await sdrService.scanSettled();
    await tick();
    expect(holdLog(radio).filter(entry => entry === 'scan:false')).toHaveLength(1);
    expect(lastHold(radio, 'scan')).toBe(false);
  });
});

describe('the USB test and the filter measurement hold the IF loop', () => {
  const saved = {
    status: sdrService.status,
    radio: sdrService.radio,
    exclusive: sdrService.exclusive,
    deviceInfo: sdrService.deviceInfo,
  };
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.usbTestRunning = false;
    vi.restoreAllMocks();
  });

  it('the USB test: held for the sweep, released after, also when it throws', async () => {
    const seenDuring = [];
    const radio = {
      holdGainLoop: vi.fn(() => true),
      pauseStreaming: () => Symbol('pause'),
      resumeStreaming: () => {},
      getDevice: () => ({
        testAllSampleRates: async () => {
          seenDuring.push(lastHold(radio, 'usbTest'));
          return [];
        },
        resetBuffer: async () => {},
      }),
    };
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = radio;
    await sdrService.runUsbTest({});
    expect(seenDuring).toEqual([true]);
    expect(lastHold(radio, 'usbTest')).toBe(false);

    radio.getDevice = () => ({ testAllSampleRates: async () => { throw new Error('unplugged'); }, resetBuffer: async () => {} });
    await expect(sdrService.runUsbTest({})).rejects.toThrow('unplugged');
    expect(lastHold(radio, 'usbTest')).toBe(false);
  });

  it('the filter measurement: held from its start to after the restore', async () => {
    const seenDuring = [];
    let token = 0;
    const radio = {
      holdGainLoop: vi.fn(() => true),
      pauseStreaming: () => ++token,
      resumeStreaming: () => {},
      whenParked: async () => true,
      isBiasTeeEnabled: () => false,
      isRunning: () => true,
      getSampleRate: () => 2_400_000,
      getFrequency: () => 145_500_000,
      setTunerFilterTable: async () => ({ accepted: false, reason: 'none' }),
      getDevice: () => ({
        measureTunerFilter: async () => {
          seenDuring.push(lastHold(radio, 'tunerFilter'));
          return { status: 'cancelled' };
        },
        readEeprom: async () => new Uint8Array(256),
        getTuner: () => ({ programFilterCodes() {}, constructor: { getInfo: () => ({ name: 'R820T' }) } }),
        isDirectSamplingActive: () => false,
        getTunerBandwidthState: () => null,
        getDetailedTransferStats: () => null,
      }),
    };
    vi.spyOn(sdrService, 'reapplyRadioSettings').mockImplementation(async () => {
      seenDuring.push(lastHold(radio, 'tunerFilter'));
    });
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.radio = radio;
    sdrService.deviceInfo = { label: 'RTL2838UHIDIR', manufacturer: 'Realtek', tuner: 'R820T', basicMode: false, biasTForced: null };
    const result = await sdrService.runTunerFilterMeasurement();
    expect(result?.code).not.toBe('busy');
    expect(seenDuring).toEqual([true, true]);
    expect(lastHold(radio, 'tunerFilter')).toBe(false);
  });
});
