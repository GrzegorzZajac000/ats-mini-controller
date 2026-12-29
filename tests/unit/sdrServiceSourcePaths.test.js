// App code (not a port). The service over a REAL RtlSdrSource:
// the catalog builds the RTL source on the engine's Radio,
// here the service tests' fake (tests/unit/helpers/fakeSdrRadio.js)
// extended to log every Radio call it is handed, so these cases pin what
// reaches the stick through the driver on the paths the connect call log
// (sdrConnectCallLog.test.js) does not walk: a reapply after a filter
// measurement with a tune pending, the HF path switched off and on again,
// a recenter behind an external converter, and a PPM the source refuses.
// The logs were recorded on the service and checked by hand against the
// driver's rules (RtlSdrSource#applySettings / #setFrequency); a reroute
// that adds, drops or reorders a call shows here as a diff.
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


const ctl = vi.hoisted(() => ({ log: [] }));
vi.mock('@/sdr/radio/radio.js', async () => {
  const fake = await import('./helpers/fakeSdrRadio.js');
  class Radio extends fake.Radio {
    constructor(options) {
      super(options);
      this.ppm = 0;
      this.agc = false;
    }

    getDevice() {
      return {
        getTuner: () => ({ constructor: { getInfo: () => ({ name: ctl.tuner }) }, getLNAGain: () => 4, getMixerGain: () => 5, getVGAGain: () => 6 }),
        getDetailedTransferStats: () => this.stats,
        getTunerBandwidthState: () => null,
      };
    }

    getFrequencyCorrection() { return this.ppm; }

    isAgcModeEnabled() { return this.agc; }
  }
  const proto = fake.Radio.prototype;
  const impl = {
    async setFrequencyCorrection(ppm) { this.ppm = ppm; },
    async setAgcMode(on) { this.agc = on; },
  };
  const NAMES = [
    'setFrequency', 'setSampleRate', 'setGain', 'setFrequencyCorrection', 'setAgcMode',
    'setLNAGain', 'setMixerGain', 'setVGAGain', 'setHfUpconverter', 'setDirectSamplingMethod', 'setTunerBandwidth',
  ];
  for (const name of NAMES) {
    const base = impl[name] ?? proto[name];
    Radio.prototype[name] = async function logged(...args) {
      if (this.running) ctl.log.push([name, ...args]);
      return base.apply(this, args);
    };
  }
  return { Radio, radios: fake.radios };
});
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: sdrService, SDR_STATUS } = await import('@/sdr/SdrService');
const { RtlSdrSource } = await import('@/sdr/sources/rtlsdr/RtlSdrSource.js');

const V4 = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PATHS-V4', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const CLASSIC = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PATHS-CL', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });
const keyOf = stick => `${stick.vendorId}:${stick.productId}:${stick.serialNumber}`;
// DirectSampling (usb/constants.js): Off 0, I 1, Q 2.
const OFF = 0;
const Q = 2;

async function connect(stick, profile = {}) {
  ctl.tuner = stick === V4 ? 'R828D' : 'R820T';
  sdrService.profiles.sticks[keyOf(stick)] = { vfos: [{ freqHz: 100_000_000, mode: 'wfm' }], ...profile };
  expect(await sdrService.connect({ ...stick })).toBe(true);
  // The connect itself is sdrConnectCallLog's; from here on only these paths.
  expect(sdrService.radio).toBeInstanceOf(RtlSdrSource);
  ctl.log.length = 0;
}

beforeEach(() => {
  ctl.log.length = 0;
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.pendingRecenterHz = null;
  sdrService.recordingEngine.disarmSchedule();
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('the service over a real RtlSdrSource (call logs)', () => {
  it('reapplyRadioSettings with a pending centre: the profile in the driver\'s order, then the PENDING centre, on its HF branch', async () => {
    await connect(CLASSIC, { ppm: 2, rtlAgc: true, gainMode: 'manual', gain: 19.7, stageGain: { lna: 7, mixer: 6, vga: 5 } });
    const before = sdrService.captureCenterHz;
    // A tune asked for 7.1 MHz while the measurement owned the stick.
    sdrService.pendingRecenterHz = 7_100_000;
    await sdrService.reapplyRadioSettings();
    expect(before).not.toBe(7_100_000);
    expect(ctl.log).toEqual([
      // RtlSdrSource#applySettings (reapply): ppm and the RTL AGC are as the
      // stick holds them already, so the gain mode, gain and stages come
      // first, then the HF path with the direct-sampling method for the
      // stick's CURRENT frequency (still the VHF centre; on HF auto a
      // classic stick keeps Q armed, which the device engages only below
      // the tuner floor), then the tuner width.
      ['setGain', 19.7],
      ['setLNAGain', 7],
      ['setMixerGain', 6],
      ['setVGAGain', 5],
      ['setHfUpconverter', true],
      ['setDirectSamplingMethod', Q],
      ['setTunerBandwidth', 0],
      // recenter(7.1 MHz) through RtlSdrSource#setFrequency: below the tuner
      // floor the method goes first (Q above 5 MHz on HF auto), then the tune.
      ['setDirectSamplingMethod', Q],
      ['setFrequency', 7_100_000],
    ]);
    expect(sdrService.pendingRecenterHz).toBeNull();
    expect(sdrService.captureCenterHz).toBe(7_100_000);
  });

  it('setHfMode auto → off → auto on a Blog V4 in VHF: the upconverter, then the same centre again, each time', async () => {
    await connect(V4);
    const centre = sdrService.captureCenterHz;
    const recentred = vi.fn();
    eventBus.on('sdrHfRecentred', recentred);
    try {
      await sdrService.setHfMode('off');
      expect(sdrService.settings.hfMode).toBe('off');
      await sdrService.setHfMode('auto');
      expect(sdrService.settings.hfMode).toBe('auto');
    } finally {
      eventBus.off('sdrHfRecentred', recentred);
    }
    // Each switch is the path, then a recenter on the centre it keeps (the
    // method follows the tune; a V4 never direct-samples: off).
    expect(ctl.log).toEqual([
      ['setHfUpconverter', false],
      ['setFrequency', centre],
      ['setDirectSamplingMethod', OFF],
      ['setHfUpconverter', true],
      ['setFrequency', centre],
      ['setDirectSamplingMethod', OFF],
    ]);
    expect(centre).toBe(99_400_000);
    expect(sdrService.captureCenterHz).toBe(centre);
    expect(recentred).not.toHaveBeenCalled();
  });

  it('setHfMode auto → off → auto on a Blog V4 at 7.1 MHz: off moves the capture to the floor, auto leaves it there', async () => {
    await connect(V4, { vfos: [{ freqHz: 7_100_000, mode: 'am' }] });
    expect(sdrService.captureCenterHz).toBeLessThan(28_800_000);
    const recentred = [];
    const onRecentred = event => recentred.push(event);
    eventBus.on('sdrHfRecentred', onRecentred);
    try {
      await sdrService.setHfMode('off');
      await sdrService.setHfMode('auto');
    } finally {
      eventBus.off('sdrHfRecentred', onRecentred);
    }
    expect(ctl.log).toEqual([
      // Off: the upconverter goes off and the V4 cannot reach 7.1 MHz any
      // more, so the capture moves to the lowest centre (24 MHz), on the
      // main input (a V4 never direct-samples: branch off).
      ['setHfUpconverter', false],
      ['setFrequency', 24_000_000],
      ['setDirectSamplingMethod', OFF],
      // Auto again: the upconverter, and the capture stays at 24 MHz (no
      // second recentred event: nothing moved).
      ['setHfUpconverter', true],
      ['setFrequency', 24_000_000],
      ['setDirectSamplingMethod', OFF],
    ]);
    expect(recentred).toEqual([{ centerHz: 24_000_000 }]);
    expect(sdrService.captureCenterHz).toBe(24_000_000);
  });

  it('recenter behind an external converter (−125 MHz): the stick tunes display − offset, on the main input', async () => {
    await connect(CLASSIC, { hfMode: 'converter', converterOffsetMhz: -125, vfos: [{ freqHz: 7_100_000, mode: 'am' }] });
    await sdrService.recenter(14_200_000);
    expect(ctl.log).toEqual([
      ['setFrequency', 139_200_000],
      ['setDirectSamplingMethod', OFF],
    ]);
    // The capture centre stays in the display (antenna) domain.
    expect(sdrService.captureCenterHz).toBe(14_200_000);
  });

  it('setPpm(NaN): the source refuses it, nothing reaches the stick, and the stored value comes back', async () => {
    await connect(CLASSIC, { ppm: 2 });
    const snapshots = [];
    const onSettings = s => snapshots.push(s.ppm);
    eventBus.on('sdrSettings', onSettings);
    try {
      await expect(sdrService.setPpm(Number.NaN)).rejects.toMatchObject({ name: 'SourceError', code: 'invalid' });
    } finally {
      eventBus.off('sdrSettings', onSettings);
    }
    expect(ctl.log).toEqual([]);
    expect(sdrService.settings.ppm).toBe(2);
    expect(sdrService.profiles.sticks[keyOf(CLASSIC)].ppm).toBe(2);
    expect(sdrService.radio.getFrequencyCorrection()).toBe(2);
    // The refusal is published too (the panel's field shows 2 again).
    expect(snapshots.at(-1)).toBe(2);
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
  });
});
