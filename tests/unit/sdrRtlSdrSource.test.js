// App code (not a port). The RTL stick as an IqSource: RtlSdrSource
// extends the engine's Radio and maps the generic surface onto it. Here
// Radio is the service tests' fake (tests/unit/helpers/fakeSdrRadio.js),
// extended to log every setter, so each generic call is pinned to the Radio
// calls it makes (setStageGain('lna') → setLNAGain, applySetting('hfPath')
// → setHfUpconverter…). Two goldens hold the adapter to the Radio calls the
// live SdrService made through applyReceiverSettings() and recenter() before
// it was routed through the adapter, frozen in tests/unit/fixtures/sdrRtlSdrSourceGoldens.json: the
// adapter's applySettings() and setFrequency() make exactly those calls, in
// that order, so the service routed through it keeps its call log.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectSampling } from '@/sdr/usb/constants.js';
import { validateCapabilities } from '@/sdr/sources/capabilities.js';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import { describeDevice } from '@/sdr/sources/rtlsdr/rtlsdrIdentity.js';
import { MAX_TUNE_HZ, TUNER_BW_OPTIONS_HZ, USB_TEST_RATES_HZ, USB_TEST_SECONDS_PER_RATE } from '@/sdr/tuning.js';
import { measurementTargets } from '@/sdr/tuner/r8xx-filter.js';
import GOLDENS from './fixtures/sdrRtlSdrSourceGoldens.json';

const ctl = vi.hoisted(() => ({ tuner: { name: 'R828D', lna: 9, mixer: 7, vga: 5 }, device: {} }));
vi.mock('@/sdr/radio/radio.js', async () => {
  const fake = await import('./helpers/fakeSdrRadio.js');
  const logged = name => async function logged(...args) {
    this.log.push([name, ...args]);
    return name === 'setTunerFilterTable' ? { accepted: true, reason: null } : undefined;
  };
  class Radio extends fake.Radio {
    getDevice() {
      const base = super.getDevice();
      const spec = ctl.tuner;
      const tuner = spec ? {
        constructor: { getInfo: () => ({ name: spec.name }) },
        getLNAGain: () => spec.lna,
        getMixerGain: () => spec.mixer,
        getVGAGain: () => spec.vga,
        ...(spec.noFilterCodes ? {} : { programFilterCodes: () => {} }),
      } : null;
      return { ...base, getTuner: () => tuner, ...ctl.device };
    }
  }
  for (const name of ['setLNAGain', 'setMixerGain', 'setVGAGain', 'setGain', 'setAgcMode', 'setFrequencyCorrection', 'enableBiasTee', 'setTunerFilterTable']) {
    Radio.prototype[name] = logged(name);
  }
  return { Radio, radios: fake.radios };
});
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: vi.fn(async () => ({ productName: 'picked' })) },
}));

const { RtlSdrSource } = await import('@/sdr/sources/rtlsdr/RtlSdrSource.js');
const load = await import('@/sdr/sources/rtlsdr/load.js');
const { RTL2832U } = await import('@/sdr/device/rtl2832u.js');
const { default: sdrService } = await import('@/sdr/SdrService');

const V4 = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, manufacturerName: 'RTLSDRBlog', productName: 'Blog V4', serialNumber: '1' });
const CLASSIC = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR', serialNumber: '2' });

const make = (options = {}) => new RtlSdrSource({ sampleRate: 2_400_000, frequency: 100_000_000, ...options });
async function started(device = CLASSIC, options = {}) {
  const source = make({ device, ...options });
  await source.start(device);
  source.log.length = 0;
  return source;
}
const calls = source => source.log.map(([name, ...args]) => [name, ...args]);

beforeEach(() => {
  ctl.tuner = { name: 'R828D', lna: 9, mixer: 7, vga: 5 };
  ctl.device = {};
});

describe('RtlSdrSource: the generic setters map onto Radio (call log)', () => {
  it('setStageGain(id) is the R8xx stage setter of that id; an unknown stage or a value off the stage is refused', async () => {
    const source = await started();
    await source.setStageGain('lna', 12);
    await source.setStageGain('mixer', 3);
    await source.setStageGain('vga', 15);
    expect(calls(source)).toEqual([['setLNAGain', 12], ['setMixerGain', 3], ['setVGAGain', 15]]);
    await expect(source.setStageGain('amp', 1)).rejects.toMatchObject({ name: 'SourceError', code: 'unsupported' });
    await expect(source.setStageGain('lna', 16)).rejects.toMatchObject({ code: 'invalid' });
    await expect(source.setStageGain('lna', 2.5)).rejects.toMatchObject({ code: 'invalid' });
    expect(calls(source)).toHaveLength(3);
  });

  it('readStageGains() is what the tuner reports, or null when it reports nothing whole', async () => {
    const source = await started();
    expect(source.readStageGains()).toEqual({ lna: 9, mixer: 7, vga: 5 });
    ctl.tuner = { name: 'R828D', lna: 9, mixer: undefined, vga: 5 };
    expect(source.readStageGains()).toBeNull();
    ctl.tuner = null;
    expect(source.readStageGains()).toBeNull();
  });

  it('applySetting maps each key onto its Radio setter, and refuses keys and values the stick does not take', async () => {
    const source = await started();
    await source.applySetting('biasT', true);
    await source.applySetting('ppm', -3);
    // The Source field and the calibration take decimals (parseDecimal).
    await source.applySetting('ppm', 1.5);
    await source.applySetting('digitalAgc', true);
    await source.applySetting('bandwidth', TUNER_BW_OPTIONS_HZ[2]);
    await source.applySetting('bandwidth', 0);
    const verdict = await source.applySetting('filterTable', { table: { v: 1 }, context: { eepromHash: 'ab' } });
    expect(verdict).toEqual({ accepted: true, reason: null });
    expect(calls(source)).toEqual([
      ['enableBiasTee', true],
      ['setFrequencyCorrection', -3],
      ['setFrequencyCorrection', 1.5],
      ['setAgcMode', true],
      ['setTunerBandwidth', TUNER_BW_OPTIONS_HZ[2]],
      ['setTunerBandwidth', 0],
      ['setTunerFilterTable', { v: 1 }, { eepromHash: 'ab' }],
    ]);
    source.log.length = 0;
    for (const [key, value] of [['bandwidth', 123_456], ['ppm', Number.NaN], ['ppm', '3'], ['hfPath', 'sideways']]) {
      await expect(source.applySetting(key, value), `${key} ${value}`).rejects.toMatchObject({ code: 'invalid' });
    }
    // No such setting on an RTL stick (offset tuning is not a Radio feature), or none at all.
    for (const key of ['offsetTuning', 'antenna', undefined]) {
      await expect(source.applySetting(key, true), String(key)).rejects.toMatchObject({ code: 'unsupported' });
    }
    expect(calls(source)).toEqual([]);
  });

  it('applySetting(\'hfPath\') running: the upconverter call of setHfMode, its verdict back; the branch waits for the next tune', async () => {
    const source = await started(V4);
    expect(await source.applySetting('hfPath', 'auto')).toEqual({ retuned: true });
    expect(await source.applySetting('hfPath', 'off')).toEqual({ retuned: true });
    // A V4 has no direct sampling: a stale branch coerces to auto, as setHfMode does.
    await source.applySetting('hfPath', 'directQ');
    expect(source.hfMode).toBe('auto');
    expect(calls(source)).toEqual([['setHfUpconverter', true, true], ['setHfUpconverter', false, true], ['setHfUpconverter', true, true]]);
  });

  it('applySetting(\'hfPath\'): a refused switch leaves the HF path (and the ranges) as they were', async () => {
    const source = await started(V4);
    const before = source.capabilities;
    source.setHfUpconverter = async () => { throw Object.assign(new Error('stall'), { type: 'UsbTransferError' }); };
    await expect(source.applySetting('hfPath', 'off')).rejects.toMatchObject({ type: 'UsbTransferError' });
    expect(source.hfMode).toBe('auto');
    expect(source.capabilities).toBe(before);
    await expect(source.setFrequency(7_100_000)).resolves.toBe(7_100_000);
  });

  it('applySetting(\'hfPath\') stopped: stored for start with the branch for the stored frequency (the pre-start pair)', async () => {
    const source = make({ device: CLASSIC, frequency: 7_100_000 });
    expect(await source.applySetting('hfPath', 'auto')).toEqual({ retuned: false, reason: 'notRunning' });
    expect(calls(source)).toEqual([['setHfUpconverter', true, false], ['setDirectSamplingMethod', DirectSampling.Q]]);
  });

  it('setSampleRate only from the offered rates; setGain null (auto) or any dB (the tuner takes its nearest step)', async () => {
    const source = await started();
    expect(await source.setSampleRate(1_024_000)).toBe(1_024_000);
    await expect(source.setSampleRate(1_000_000)).rejects.toMatchObject({ code: 'invalid' });
    expect(source.getSampleRate()).toBe(1_024_000);
    await source.setGain(null);
    await source.setGain(30.5);
    // A profile's stored gain is not range-checked on load; the service
    // sends it as it is and the R8xx picks its nearest step, as today.
    await source.setGain(50);
    await expect(source.setGain(Number.NaN)).rejects.toMatchObject({ code: 'invalid' });
    await expect(source.setGain('30')).rejects.toMatchObject({ code: 'invalid' });
    expect(calls(source)).toEqual([['setGain', null], ['setGain', 30.5], ['setGain', 50]]);
  });

  it('setFrequency: outside every range is out-of-range (nothing programmed); a non-number is invalid', async () => {
    const source = await started(CLASSIC, { hfMode: 'off' });
    await expect(source.setFrequency(MAX_TUNE_HZ + 1)).rejects.toMatchObject({ code: 'out-of-range' });
    await expect(source.setFrequency(-5)).rejects.toMatchObject({ code: 'out-of-range' });
    // HF off: below the 24 MHz floor nothing reaches the stick.
    await expect(source.setFrequency(7_100_000)).rejects.toMatchObject({ code: 'out-of-range' });
    await expect(source.setFrequency(Number.NaN)).rejects.toMatchObject({ code: 'invalid' });
    expect(calls(source)).toEqual([]);
    expect(await source.setFrequency(145_000_000)).toBe(145_000_000);
    expect(source.getFrequency()).toBe(145_000_000);
  });

  it('basic mode (unknown tuner): the descriptor says not tunable, yet the calls reach Radio as the service\'s do today', async () => {
    // The RTL2832U records a nominal centre with no PLL (the spectrum axis
    // follows it) and takes gain with no tuner to program; the panels gate
    // on capabilities.tunable. A refusal here would change what the service
    // does once it calls through the adapter.
    ctl.tuner = null;
    const source = make({ device: CLASSIC });
    await source.start(CLASSIC, { basicMode: true });
    source.log.length = 0;
    expect(source.capabilities.basicMode).toBe(true);
    expect(source.capabilities.tunable).toBe(false);
    expect(await source.setFrequency(100e6)).toBe(100e6);
    await source.setGain(10);
    await source.setStageGain('lna', 3);
    expect(calls(source)).toEqual([['setFrequency', 100e6], ['setDirectSamplingMethod', DirectSampling.Q], ['setGain', 10], ['setLNAGain', 3]]);
  });

  it('start() needs the device the caller chose (the picker is the caller\'s: catalog requestDevice)', async () => {
    await expect(make().start(null)).rejects.toMatchObject({ code: 'invalid' });
    expect(await load.requestDevice()).toEqual({ productName: 'picked' });
    expect(RTL2832U.requestDevice).toHaveBeenCalledTimes(1);
  });
});

describe('RtlSdrSource: capabilities and identity', () => {
  it('before an open, the static descriptor; once open, the stick\'s own, the same object on every read', async () => {
    expect(RtlSdrSource.staticCapabilities()).toBe(RTLSDR_STATIC_CAPABILITIES);
    expect(make().capabilities).toBe(RTLSDR_STATIC_CAPABILITIES);
    const source = await started(V4);
    const caps = source.capabilities;
    expect(validateCapabilities(caps)).toBe(caps);
    expect(source.capabilities).toBe(caps);
    expect(caps).toBe(rtlsdrCapabilities(describeDevice(V4, { tuner: 'R828D', basicMode: false }), { hfMode: 'auto' }));
    expect(caps).toMatchObject({ label: 'Blog V4', chip: 'R828D', tcxo: true, hf: { options: ['auto', 'converter', 'off'] } });
    expect(source.deviceInfo).toEqual(describeDevice(V4, { tuner: 'R828D', basicMode: false }));
    // The HF path moves the ranges: a new descriptor, then stable again.
    await source.applySetting('hfPath', 'off');
    expect(source.capabilities).not.toBe(caps);
    expect(source.capabilities.ranges).toEqual([{ fromHz: 24_000_000, toHz: MAX_TUNE_HZ }]);
    expect(source.capabilities).toBe(source.capabilities);
  });

  it('getStats() is the device\'s transfer stats (null with no device, or when they throw)', async () => {
    const stats = { totalTransfers: 3, droppedTransfers: 0, totalBytes: 9, controlEpoch: 2 };
    const source = await started();
    source.stats = stats;
    expect(source.getStats()).toBe(stats);
    ctl.device = { getDetailedTransferStats: () => { throw new Error('closed'); } };
    expect(source.getStats()).toBeNull();
    const idle = make();
    idle.getDevice = () => null;
    expect(idle.getStats()).toBeNull();
  });

  // the read twin of applySetting, so the service's
  // settings snapshot asks the source and not the RTL2832U.
  it('readSetting(\'bandwidth\') is the tuner\'s filter state; anything else, no device or a throw is null', async () => {
    const state = { requestedHz: 1_500_000, passband: { lowHz: 1, highHz: 2 }, codes: null, warnings: [] };
    const source = await started();
    ctl.device = { getTunerBandwidthState: () => state };
    expect(source.readSetting('bandwidth')).toBe(state);
    for (const key of ['ppm', 'nope', undefined]) expect(source.readSetting(key), String(key)).toBeNull();
    ctl.device = { getTunerBandwidthState: () => { throw new Error('closed'); } };
    expect(source.readSetting('bandwidth')).toBeNull();
    ctl.device = { getTunerBandwidthState: () => undefined };
    expect(source.readSetting('bandwidth')).toBeNull();
    const idle = make();
    idle.getDevice = () => null;
    expect(idle.readSetting('bandwidth')).toBeNull();
    expect(source.log).toEqual([]);
  });

  it('load.js: createSource() builds an RtlSdrSource from the catalog\'s options', () => {
    const source = load.createSource({ sampleRate: 1_024_000, frequency: 145e6, gain: null, device: V4 });
    expect(source).toBeInstanceOf(RtlSdrSource);
    expect(source.getSampleRate()).toBe(1_024_000);
    expect(source.usbDevice).toBe(V4);
  });
});

describe('RtlSdrSource: the tools (rtlsdrTools.js)', () => {
  it('tool(id) for each tool the capabilities list, null for calibrate (a stream job, not the device\'s) and unknown ids', async () => {
    const source = await started();
    expect(source.tool('usbTest')).toMatchObject({ ratesHz: USB_TEST_RATES_HZ, secondsPerRate: USB_TEST_SECONDS_PER_RATE });
    expect(source.tool('eeprom')).toMatchObject({ bytes: 256 });
    expect(source.tool('tunerFilter')).toBeTruthy();
    expect(source.tool('calibrate')).toBeNull();
    expect(source.tool('nope')).toBeNull();
    expect(source.tool('usbTest')).toBe(source.tool('usbTest'));
  });

  it('usbTest runs the device sweep and flushes the FIFO; eeprom reads and hashes like the service', async () => {
    const eeprom = new Uint8Array(256).map((_, i) => (i * 7) & 0xff);
    const sweep = vi.fn(async () => [{ rateHz: 1, ok: true }]);
    const flush = vi.fn(async () => {});
    ctl.device = { testAllSampleRates: sweep, resetBuffer: flush, readEeprom: async () => eeprom };
    const source = await started();
    const cancelled = () => false;
    const onRate = () => {};
    expect(await source.tool('usbTest').run({ onRate, cancelled })).toEqual([{ rateHz: 1, ok: true }]);
    expect(sweep).toHaveBeenCalledWith({ onRate, cancelled });
    await source.tool('usbTest').flush();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(await source.tool('eeprom').read()).toBe(eeprom);
    const saved = sdrService.radio;
    try {
      sdrService.radio = source;
      expect(await source.tool('eeprom').hash()).toBe(await sdrService.hashEeprom());
    } finally {
      sdrService.radio = saved;
    }
    expect(await source.tool('eeprom').hash()).toMatch(/^[0-9a-f]{16}$/);
    ctl.device = { readEeprom: async () => { throw new Error('nak'); } };
    expect(await source.tool('eeprom').hash()).toBeNull();
  });

  it('tunerFilter: the service\'s device refusals, and the measurement with the service\'s targets', async () => {
    const measure = vi.fn(async () => ({ status: 'cancelled' }));
    ctl.device = { measureTunerFilter: measure, isDirectSamplingActive: () => false };
    const source = await started();
    const filter = source.tool('tunerFilter');
    expect(filter.blockedBy()).toBeNull();
    ctl.device = { measureTunerFilter: measure, isDirectSamplingActive: () => true };
    expect(filter.blockedBy()).toBe('direct-sampling');
    ctl.device = { measureTunerFilter: measure, isDirectSamplingActive: () => false };
    source.isBiasTeeEnabled = () => true;
    expect(filter.blockedBy()).toBe('bias-t');
    source.isBiasTeeEnabled = () => false;
    ctl.tuner = { name: 'R820T', noFilterCodes: true };
    expect(filter.blockedBy()).toBe('unsupported-tuner');
    ctl.tuner = { name: 'R828D', lna: 1, mixer: 1, vga: 1 };
    // No device (closed, or lost meanwhile): nothing to measure, as usbTest.run says.
    const closed = make();
    closed.getDevice = () => null;
    expect(await closed.tool('tunerFilter').measure({ eepromHash: null })).toBeNull();
    const onProgress = () => {};
    const cancelled = () => false;
    expect(await filter.measure({ onProgress, cancelled, eepromHash: 'cafe' })).toEqual({ status: 'cancelled' });
    expect(measure).toHaveBeenCalledWith({
      onProgress,
      cancelled,
      targetsHz: measurementTargets(TUNER_BW_OPTIONS_HZ, RTLSDR_STATIC_CAPABILITIES.sampleRates),
      maxRate: Math.max(...RTLSDR_STATIC_CAPABILITIES.sampleRates),
      eepromHash: 'cafe',
    });
  });
});

// --- goldens: the service's Radio calls, frozen ---------------------------------------
//
// tests/unit/fixtures/sdrRtlSdrSourceGoldens.json holds the Radio calls the
// live SdrService made on 2026-10-16 through its bare-shell path (a plain
// Radio, before it was routed through the adapter): applyReceiverSettings
// over V4 / classic × 5 profiles × 3 centres × pre-start / reapply, and
// recenter over V4 / classic × 5 HF modes × 5 frequencies (with whether the
// path reaches the frequency at all). Frozen so the pin outlives that path:
// the adapter must keep making exactly these calls, in this order.
// Regenerating it is a deliberate act: only from a service whose bare-shell
// path still exists, by the method its first version used.
// One deliberate edit since (2026-10-16, a hardware finding: HF Auto is the Q
// branch on a non-V4 stick): the three classic-stick Auto rows below 5 MHz
// (applySettings at 2 MHz before start and on reapply, setFrequency at
// 1.5 MHz) select direct sampling Q (2) where they selected I (1); nothing
// else changed.
const DEVICES = { V4, CLASSIC };

describe('RtlSdrSource: the same Radio calls the service made (frozen goldens)', () => {
  it('applySettings(settings) makes applyReceiverSettings\' calls: every profile × centre × stick, before start and on reapply', async () => {
    expect(GOLDENS.applySettings).toHaveLength(60);
    for (const row of GOLDENS.applySettings) {
      const device = DEVICES[row.device];
      const mine = make({ device, frequency: row.centreHz });
      if (row.reapply) await mine.start(device);
      mine.log.length = 0;
      await mine.applySettings({ ...row.settings, sampleRate: 2_400_000 }, { reapply: row.reapply });
      expect(calls(mine), JSON.stringify({ ...row, calls: undefined })).toEqual(row.calls);
    }
  });

  it('setFrequency(hz) running makes recenter(hz)\'s calls, in its order; where the path does not reach, it refuses', async () => {
    expect(GOLDENS.setFrequency).toHaveLength(50);
    expect(GOLDENS.setFrequency.filter(r => r.reachable)).toHaveLength(32);
    for (const row of GOLDENS.setFrequency) {
      const mine = await started(DEVICES[row.device], { hfMode: row.hfMode });
      const label = JSON.stringify({ ...row, calls: undefined });
      if (!row.reachable) {
        await expect(mine.setFrequency(row.hz), label).rejects.toMatchObject({ code: 'out-of-range' });
        expect(calls(mine), label).toEqual([]);
        continue;
      }
      await mine.setFrequency(row.hz);
      expect(calls(mine), label).toEqual(row.calls);
    }
  });
});
