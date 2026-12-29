// App code (not a port). The 30 MHz auto-switch of SdrService#tune over a
// real RtlSdrSource on the service tests' fake Radio (the call log pattern of
// sdrServiceSourcePaths.test.js).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';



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
const { HF_AUTO_SWITCH_HZ, hfCrossingOf } = await import('@/sdr/SdrService');
const { defaultBandwidthFor } = await import('@/sdr/vfo/demod-factory.js');

const V4 = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PATHS-V4', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const V4L = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PATHS-V4L', productName: 'Blog V4L', manufacturerName: 'RTLSDRBlog' });
const CLASSIC = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'PATHS-CL', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });
const keyOf = stick => `${stick.vendorId}:${stick.productId}:${stick.serialNumber}`;
// DirectSampling (usb/constants.js): Off 0, I 1, Q 2.
const OFF = 0;
const Q = 2;

async function connect(stick, profile = {}) {
  // A V4L's R828S answers like an R820T (the probe finds the R820T driver).
  ctl.tuner = stick === V4 ? 'R828D' : 'R820T';
  sdrService.profiles.sticks[keyOf(stick)] = { vfos: [{ freqHz: 100_000_000, mode: 'wfm', bandwidth: 180_000 }], ...profile };
  expect(await sdrService.connect({ ...stick })).toBe(true);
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


function listen() {
  const seen = [];
  const on = event => seen.push(event);
  eventBus.on('sdrHfAutoSwitched', on);
  return { seen, off: () => eventBus.off('sdrHfAutoSwitched', on) };
}
const vfoA = () => sdrService.vfos[0];
// The index of the first call that tunes the stick below `hz`.
const firstTuneBelow = hz => ctl.log.findIndex(([name, value]) => name === 'setFrequency' && value < hz);

describe('hfCrossingOf', () => {
  it('names a tune through 30 MHz, either way, and nothing that stays on one side', () => {
    expect(HF_AUTO_SWITCH_HZ).toBe(30_000_000);
    expect(hfCrossingOf(145_500_000, 7_100_000)).toBe('down');
    expect(hfCrossingOf(30_000_000, 29_999_999)).toBe('down');
    expect(hfCrossingOf(7_100_000, 30_000_000)).toBe('up');
    expect(hfCrossingOf(7_100_000, 14_200_000)).toBeNull();
    expect(hfCrossingOf(100_000_000, 145_500_000)).toBeNull();
  });
});

describe('the 30 MHz auto-switch', () => {
  let events;
  beforeEach(() => { events = listen(); });
  afterEach(() => events.off());

  it('a Blog V4 with HF off: down to 7.1 MHz turns the upconverter on BEFORE the tune, and WFM becomes AM at its default width; back up restores both', async () => {
    await connect(V4, { hfMode: 'off' });
    await sdrService.tune('A', 7_100_000);
    expect(sdrService.settings.hfMode).toBe('auto');
    expect(vfoA()).toMatchObject({ freqHz: 7_100_000, mode: 'am', bandwidth: defaultBandwidthFor('am') });
    const on = ctl.log.findIndex(([name, value]) => name === 'setHfUpconverter' && value === true);
    expect(on).toBeGreaterThan(-1);
    expect(firstTuneBelow(HF_AUTO_SWITCH_HZ)).toBeGreaterThan(on);
    expect(sdrService.captureCenterHz).toBeLessThan(HF_AUTO_SWITCH_HZ);
    expect(events.seen).toEqual([{ band: 'hf', vfoId: 'A', mode: 'am' }]);

    await sdrService.tune('A', 100_000_000);
    expect(vfoA()).toMatchObject({ freqHz: 100_000_000, mode: 'wfm', bandwidth: 180_000 });
    expect(sdrService.settings.hfMode).toBe('off');
    expect(events.seen).toHaveLength(2);
    expect(events.seen[1]).toEqual({ band: 'vhf', vfoId: 'A', mode: 'wfm' });
  });

  it('a classic stick with HF off: down turns on HF auto (direct sampling, Q branch) before the tune', async () => {
    await connect(CLASSIC, { hfMode: 'off', vfos: [{ freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500 }] });
    await sdrService.tune('A', 3_600_000);
    expect(sdrService.settings.hfMode).toBe('auto');
    const q = ctl.log.findIndex(([name, value]) => name === 'setDirectSamplingMethod' && value === Q);
    expect(q).toBeGreaterThan(-1);
    expect(firstTuneBelow(24_000_000)).toBeGreaterThan(q);
    expect(vfoA()).toMatchObject({ mode: 'am', bandwidth: defaultBandwidthFor('am') });
    expect(events.seen).toHaveLength(1);
  });

  it('with HF already on Auto (the default) only the mode changes; an AM VFO changes nothing and says nothing', async () => {
    await connect(V4);
    expect(sdrService.settings.hfMode).toBe('auto');
    await sdrService.tune('A', 9_420_000);
    expect(vfoA().mode).toBe('am');
    expect(events.seen).toEqual([{ band: 'hf', vfoId: 'A', mode: 'am' }]);
    await sdrService.tune('A', 118_100_000);
    expect(vfoA().mode).toBe('wfm');
    expect(sdrService.settings.hfMode).toBe('auto');
    sdrService.setVfoMode('A', 'am');
    const count = events.seen.length;
    await sdrService.tune('A', 6_070_000);
    expect(vfoA().mode).toBe('am');
    expect(events.seen).toHaveLength(count);
  });

  it("a user's change inside HF is theirs: tunes within HF leave it; the next crossing brings the VHF mode back", async () => {
    await connect(V4, { hfMode: 'off' });
    await sdrService.tune('A', 7_100_000);
    sdrService.setVfoMode('A', 'lsb');
    await sdrService.tune('A', 7_150_000);
    await sdrService.tune('A', 3_700_000);
    expect(vfoA().mode).toBe('lsb');
    expect(sdrService.settings.hfMode).toBe('auto');
    await sdrService.tune('A', 100_000_000);
    expect(vfoA().mode).toBe('wfm');
  });

  it('an HF setting the user changes inside HF is not undone on the way up', async () => {
    await connect(CLASSIC, { hfMode: 'off' });
    await sdrService.tune('A', 7_100_000);
    await sdrService.setHfMode('directI');
    await sdrService.tune('A', 100_000_000);
    expect(sdrService.settings.hfMode).toBe('directI');
  });

  it('an external converter or a manual direct-sampling branch is an HF path already: left alone', async () => {
    await connect(CLASSIC, { hfMode: 'directQ' });
    await sdrService.tune('A', 7_100_000);
    expect(sdrService.settings.hfMode).toBe('directQ');
    expect(vfoA().mode).toBe('am');
  });

  it('the path stays on while another VFO is still below 30 MHz', async () => {
    await connect(V4, { hfMode: 'off' });
    await sdrService.tune('A', 7_100_000);
    const b = sdrService.addVfo(7_120_000, 'am');
    sdrService.setActiveVfo?.('A');
    await sdrService.tune('A', 100_000_000);
    expect(sdrService.vfos.find(v => v.id === b).freqHz).toBeLessThan(HF_AUTO_SWITCH_HZ);
    expect(sdrService.settings.hfMode).toBe('auto');
  });

  it('works idle too: the profile follows (path and mode), nothing reaches a stick', async () => {
    sdrService.settings.hfMode = 'off';
    sdrService.vfos = [{ ...sdrService.vfos[0], id: 'A', freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500 }];
    await sdrService.tune('A', 7_100_000);
    expect(sdrService.settings.hfMode).toBe('auto');
    expect(vfoA().mode).toBe('am');
    await sdrService.tune('A', 145_500_000);
    expect(vfoA()).toMatchObject({ mode: 'nfm', bandwidth: 12_500 });
    expect(sdrService.settings.hfMode).toBe('off');
    expect(ctl.log).toEqual([]);
  });
});

// Basic support for the Blog V4L: no HF path yet, so the
// auto-switch never turns one on, never changes the VFO's mode and says
// nothing; a tune below the 24 MHz tuner floor is refused as on any stick
// with HF off.
describe('the 30 MHz auto-switch on a Blog V4L (basic support)', () => {
  let events;
  beforeEach(() => { events = listen(); });
  afterEach(() => events.off());

  it('identifies as Blog V4L · R828S, never as a V4', async () => {
    await connect(V4L, { hfMode: 'off' });
    expect(sdrService.deviceInfo).toMatchObject({ label: 'Blog V4L', tuner: 'R828S' });
    expect(sdrService.isV4LiteStick()).toBe(true);
    expect(sdrService.isV4Stick()).toBe(false);
    expect(sdrService.capabilities.hf).toMatchObject({ options: ['off'], upconverterHz: null, unavailable: 'notYet' });
  });

  it('a tune down to 25 MHz (above the floor) leaves the HF setting and the mode, and announces nothing', async () => {
    for (const hfMode of ['off', 'auto']) {
      await connect(V4L, { hfMode });
      await sdrService.tune('A', 25_000_000);
      expect(sdrService.settings.hfMode, hfMode).toBe(hfMode);
      expect(vfoA()).toMatchObject({ freqHz: 25_000_000, mode: 'wfm' });
      expect(ctl.log.some(([name, value]) => name === 'setHfUpconverter' && value === true), hfMode).toBe(false);
      expect(ctl.log.some(([name, value]) => name === 'setDirectSamplingMethod' && value !== OFF), hfMode).toBe(false);
      await sdrService.disconnect();
    }
    expect(events.seen).toEqual([]);
  });

  it('a tune below 24 MHz is refused as on a stick with HF off: the VFO, the mode and the setting stay', async () => {
    await connect(V4L);
    expect(sdrService.settings.hfMode).toBe('auto');
    await expect(sdrService.tune('A', 7_100_000)).rejects.toThrow();
    expect(vfoA()).toMatchObject({ freqHz: 100_000_000, mode: 'wfm' });
    expect(sdrService.settings.hfMode).toBe('auto');
    expect(ctl.log.some(([name, value]) => name === 'setDirectSamplingMethod' && value === Q)).toBe(false);
    expect(firstTuneBelow(24_000_000)).toBe(-1);
    expect(events.seen).toEqual([]);
  });

  it('145 MHz tunes as on any stick', async () => {
    await connect(V4L);
    await sdrService.tune('A', 145_000_000);
    expect(vfoA().freqHz).toBe(145_000_000);
    expect(sdrService.status).toBe(SDR_STATUS.RUNNING);
  });
});
