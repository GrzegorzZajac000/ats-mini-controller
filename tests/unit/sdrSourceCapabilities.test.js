// App code (not a port). The device abstraction's vocabulary: the
// SourceCapabilities validator, the frozen "nothing" descriptor, the RTL-SDR
// literal every SDR panel falls back to before the service publishes one, and
// useSdrCapabilities().
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The error table runs against the live service's connect (its
// normalizeError is not exported): the engine's Radio is faked as in
// sdrFollowCentre.test.js, with a start or a post-start step that throws
// what each row names.
const ctl = vi.hoisted(() => ({ startError: null }));
vi.mock('@/sdr/radio/radio.js', async () => {
  const fake = await import('./helpers/fakeSdrRadio.js');
  class Radio extends fake.Radio {
    async start(device, options) {
      if (ctl.startError) throw ctl.startError;
      return super.start(device, options);
    }
  }
  return { Radio, radios: fake.radios };
});
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));
import config from '@/const/config';
import { SCAN_SETTLE_MS } from '@/sdr/scan/scanEngine.js';
import {
  GAIN_MAX_DB,
  GAIN_MIN_DB,
  MAX_TUNE_HZ,
  TUNER_BW_OPTIONS_HZ,
  USB_TEST_RATES_HZ,
  USB_TEST_SECONDS_PER_RATE,
} from '@/sdr/tuning';
import { BLOG_V4_UPCONVERTER_HZ as HF_UPCONVERTER_HZ } from '@/sdr/tuner/blogV4.js';
import { RadioError } from '@/sdr/errors.js';
import {
  NO_CAPABILITIES, SAMPLE_FORMATS, freezeCapabilities, validateCapabilities,
} from '@/sdr/sources/capabilities.js';
import { IQ_FORMATS } from '@/sdr/tuning';
import { IqSource } from '@/sdr/sources/IqSource.js';
import {
  CAUSE_CLASSES, SOURCE_ERROR_CODES, SourceError, causeClass, connectErrorFor, isPickerCancel, toSourceError, transportAdvice,
} from '@/sdr/sources/sourceErrors.js';
import { SDR_TRANSFER_SOURCE_CODES } from '@/reporting/sdrFacts';
import {
  bytesPerFrame, bytesPerSample, defaultIqFormatFor, iqFormatsFor, sigmfDatatype,
} from '@/sdr/sources/formats.js';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';

const deepFrozen = value => {
  if (value === null || typeof value !== 'object') return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every(deepFrozen);
};

const V4_INFO = Object.freeze({
  label: 'Blog V4', manufacturer: 'RTLSDRBlog', serialNumber: '00000001',
  vendorId: 0x0bda, productId: 0x2838, tuner: 'R828D', basicMode: false, biasTForced: null,
});
const CLASSIC_INFO = Object.freeze({
  label: 'RTL2838UHIDIR', manufacturer: 'Realtek', serialNumber: '00000001',
  vendorId: 0x0bda, productId: 0x2838, tuner: 'R820T', basicMode: false, biasTForced: null,
});

describe('the RTL-SDR static capabilities', () => {
  it('are deeply frozen and pass the validator', () => {
    expect(deepFrozen(RTLSDR_STATIC_CAPABILITIES)).toBe(true);
    expect(() => validateCapabilities(RTLSDR_STATIC_CAPABILITIES)).not.toThrow();
  });

  it('say what the idle Source panel shows today', () => {
    const caps = RTLSDR_STATIC_CAPABILITIES;
    expect(caps).toMatchObject({
      driverId: 'rtlsdr',
      transport: 'webusb',
      label: 'RTL-SDR',
      chip: null,
      basicMode: false,
      tunable: true,
      maxTuneHz: MAX_TUNE_HZ,
      sampleFormat: 'cu8',
      dcSpike: true,
      ppm: true,
      digitalAgc: true,
      tcxo: false,
      biasT: { forced: null },
      playback: null,
    });
    // The rate list is the Source panel's (config.sdr), written out here so
    // this file imports no config: pinned equal.
    expect(caps.sampleRates).toEqual(config.sdr.sampleRates);
    expect(caps.defaultSampleRate).toBe(config.sdr.defaultSampleRate);
    expect(caps.unstableAboveHz).toBe(config.sdr.unstableAbove);
    expect(caps.retuneSettleMs).toBe(SCAN_SETTLE_MS);
    expect(caps.gain.auto).toBe(true);
    expect(caps.gain.manual).toEqual({ minDb: GAIN_MIN_DB, maxDb: GAIN_MAX_DB, stepDb: 0.1 });
    expect(caps.gain.stages.map(s => [s.id, s.labelKey, s.min, s.max, s.step, s.defaultValue])).toEqual([
      ['lna', 'advanced.lna', 0, 15, 1, 11],
      ['mixer', 'advanced.mixer', 0, 15, 1, 10],
      ['vga', 'advanced.vga', 0, 15, 1, 8],
    ]);
    // Not a V4 before open: the classic HF choices, direct sampling below
    // 24 MHz, on Auto the Q branch all the way down.
    expect(caps.hf).toEqual({ options: ['auto', 'directI', 'directQ', 'converter', 'off'], upconverterHz: null });
    expect(caps.ranges).toEqual([
      { fromHz: 0, toHz: 23_999_999, path: 'directQ' },
      { fromHz: 24_000_000, toHz: MAX_TUNE_HZ },
    ]);
    expect(caps.bandwidth).toEqual({ optionsHz: TUNER_BW_OPTIONS_HZ });
    expect(caps.tools).toEqual({
      usbTest: { ratesHz: USB_TEST_RATES_HZ, secondsPerRate: USB_TEST_SECONDS_PER_RATE },
      eeprom: { bytes: 256 },
      tunerFilter: true,
      calibrate: true,
    });
  });

  it('an open Blog V4: TCXO, the upconverter HF path, no direct sampling, its name and tuner', () => {
    const caps = rtlsdrCapabilities(V4_INFO, { hfMode: 'auto', converterOffsetMhz: 0 });
    expect(() => validateCapabilities(caps)).not.toThrow();
    expect(deepFrozen(caps)).toBe(true);
    expect(caps).toMatchObject({ label: 'Blog V4', chip: 'R828D', tcxo: true, basicMode: false, tunable: true });
    expect(caps.hf).toEqual({ options: ['auto', 'converter', 'off'], upconverterHz: HF_UPCONVERTER_HZ });
    expect(caps.ranges).toEqual([
      { fromHz: 0, toHz: HF_UPCONVERTER_HZ - 1, path: 'upconverter' },
      { fromHz: HF_UPCONVERTER_HZ, toHz: MAX_TUNE_HZ },
    ]);
    // HF off: the tuner's own floor only.
    expect(rtlsdrCapabilities(V4_INFO, { hfMode: 'off' }).ranges).toEqual([{ fromHz: 24_000_000, toHz: MAX_TUNE_HZ }]);
  });

  it('the V4 strings without an R828D are not a V4 (the service rule)', () => {
    const caps = rtlsdrCapabilities({ ...V4_INFO, tuner: 'R820T' }, {});
    expect(caps.tcxo).toBe(false);
    expect(caps.hf.options).toContain('directI');
  });

  it('a hard-wired bias-T and basic mode (unknown tuner)', () => {
    const smartee = rtlsdrCapabilities({ ...CLASSIC_INFO, label: 'NESDR SMArTee', biasTForced: 'hardwired' }, {});
    expect(smartee.biasT).toEqual({ forced: 'hardwired' });
    const basic = rtlsdrCapabilities({ ...CLASSIC_INFO, tuner: null, basicMode: true }, {});
    expect(basic).toMatchObject({ basicMode: true, tunable: false, chip: null });
    expect(() => validateCapabilities(basic)).not.toThrow();
  });

  it('is referentially stable: the same inputs give the same object, idle inputs the static one', () => {
    const a = rtlsdrCapabilities(CLASSIC_INFO, { hfMode: 'auto', converterOffsetMhz: 0, gain: 10 });
    const b = rtlsdrCapabilities({ ...CLASSIC_INFO }, { hfMode: 'auto', converterOffsetMhz: 0, gain: 30 });
    expect(b).toBe(a);
    expect(rtlsdrCapabilities(CLASSIC_INFO, { hfMode: 'off' })).not.toBe(a);
    expect(rtlsdrCapabilities(null, {})).toBe(RTLSDR_STATIC_CAPABILITIES);
    expect(rtlsdrCapabilities(null, null)).toBe(RTLSDR_STATIC_CAPABILITIES);
  });

  it('a converter offset moves every range into the display domain', () => {
    // Ham It Up: −125 MHz (the stick hears RF + 125 MHz), so the tuner's
    // 24 MHz floor is below 0 Hz on the antenna and nothing below it is left.
    const caps = rtlsdrCapabilities(CLASSIC_INFO, { hfMode: 'converter', converterOffsetMhz: -125 });
    expect(caps.ranges).toEqual([{ fromHz: 0, toHz: MAX_TUNE_HZ }]);
    const up = rtlsdrCapabilities(CLASSIC_INFO, { hfMode: 'off', converterOffsetMhz: 100 });
    expect(up.ranges).toEqual([{ fromHz: 124_000_000, toHz: MAX_TUNE_HZ }]);
  });
});

describe('useSdrCapabilities()', () => {
  // A fresh store, EventBus and provider per test (the error table below
  // registers the real service in the module instance this file imported).
  async function fresh() {
    vi.resetModules();
    const store = await import('@/sdr/sdrStore');
    const { default: eventBus } = await import('@/class/EventBus');
    const { SdrProvider, useSdr } = await import('@/features/sdr/SdrProvider/SdrProvider');
    const hook = await import('@/features/sdr/useSdrCapabilities.js');
    const { RTLSDR_STATIC_CAPABILITIES: statics, rtlsdrCapabilities: capsOf } = await import('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js');
    return { store, eventBus, SdrProvider, useSdr, hook, statics, capsOf };
  }

  // An engine as the store reads it: a status, the VFOs, a settings snapshot.
  const fakeEngine = (settings, deviceInfo = null) => ({
    snapshotStatus: () => ({ status: deviceInfo ? 'running' : 'idle', error: null, deviceInfo }),
    getVfos: () => [{ id: 'A', freqHz: 145_500_000, mode: 'nfm', bandwidth: 12_500, stepHz: 12_500, squelch: 0, muted: false }],
    getActiveVfo: () => ({ id: 'A' }),
    snapshotSettings: () => settings,
  });

  afterEach(() => vi.resetModules());

  it('is the named and the default export', async () => {
    const { hook } = await fresh();
    expect(hook.default).toBe(hook.useSdrCapabilities);
  });

  it('returns the RTL static literal while idle (no engine, empty settings)', async () => {
    const { SdrProvider, hook, statics } = await fresh();
    const { result } = renderHook(() => hook.useSdrCapabilities(), { wrapper: SdrProvider });
    expect(result.current).toBe(statics);
  });

  it('returns the RTL static literal when the snapshot has no capabilities yet', async () => {
    const { store, SdrProvider, hook, statics } = await fresh();
    store.registerService(fakeEngine({ sampleRate: 2_400_000 }));
    const { result } = renderHook(() => hook.useSdrCapabilities(), { wrapper: SdrProvider });
    expect(result.current).toBe(statics);
  });

  it('returns what the engine publishes once it does', async () => {
    const { store, SdrProvider, hook } = await fresh();
    const published = freezeCapabilities({ ...NO_CAPABILITIES, driverId: 'fake', label: 'Fake' });
    store.registerService(fakeEngine({ capabilities: published }));
    const { result } = renderHook(() => hook.useSdrCapabilities(), { wrapper: SdrProvider });
    expect(result.current).toBe(published);
  });

  // Until the service publishes `settings.capabilities`, the open
  // stick's own facts in the snapshot say what it is: a Blog V4 must not
  // show the classic stick's direct-sampling rows.
  it('derives them from the session\'s device info and settings while none are published', async () => {
    // capsOf: the module instance the hook reads (fresh() reset the modules).
    const { store, eventBus, SdrProvider, hook, statics, capsOf } = await fresh();
    const { act, render } = await import('@testing-library/react');
    const { memo } = await import('react');
    store.registerService(fakeEngine({ sampleRate: 2_400_000, hfMode: 'auto', converterOffsetMhz: 0 }, V4_INFO));
    let renders = 0;
    let seen = null;
    const CapsReader = memo(() => { renders += 1; seen = hook.useSdrCapabilities(); return null; });
    render(<SdrProvider><CapsReader /></SdrProvider>);
    expect(seen).not.toBe(statics);
    expect(seen).toBe(capsOf(V4_INFO, { hfMode: 'auto' }));
    expect(seen).toMatchObject({ tcxo: true, label: 'Blog V4', chip: 'R828D' });
    expect(seen.hf.options).toEqual(['auto', 'converter', 'off']);
    const derived = seen;
    const before = renders;
    // A setting that moves nothing in the descriptor, with new snapshot objects: same reference, no render.
    act(() => eventBus.emit('sdrSettings', { sampleRate: 2_400_000, hfMode: 'auto', converterOffsetMhz: 0, gain: 12 }));
    act(() => eventBus.emit('sdrStatus', { status: 'running', error: null, deviceInfo: { ...V4_INFO } }));
    expect(renders).toBe(before);
    expect(seen).toBe(derived);
    // HF off moves the ranges.
    act(() => eventBus.emit('sdrSettings', { sampleRate: 2_400_000, hfMode: 'off', converterOffsetMhz: 0, gain: 12 }));
    expect(renders).toBe(before + 1);
    expect(seen.ranges).toEqual([{ fromHz: 24_000_000, toHz: MAX_TUNE_HZ }]);
    // The stick goes (no device info): the static ones again.
    act(() => eventBus.emit('sdrStatus', { status: 'idle', error: null, deviceInfo: null }));
    expect(seen).toBe(statics);
  });

  it('wakes only when the capabilities change, not on every settings or VFO event', async () => {
    const { store, eventBus, SdrProvider, useSdr, hook } = await fresh();
    const { act, render } = await import('@testing-library/react');
    const { memo } = await import('react');
    const classic = rtlsdrCapabilities(CLASSIC_INFO, { hfMode: 'auto' });
    store.registerService(fakeEngine({ sampleRate: 2_400_000, hfMode: 'auto', capabilities: classic }));
    const renders = { caps: 0, session: 0 };
    let seen = null;
    // memo(): the provider's own re-render must not reach them; only their
    // own subscriptions can.
    const CapsReader = memo(() => { renders.caps += 1; seen = hook.useSdrCapabilities(); return null; });
    const SessionReader = memo(() => { renders.session += 1; useSdr(); return null; });
    render(<SdrProvider><CapsReader /><SessionReader /></SdrProvider>);
    expect(seen).toBe(classic);
    const before = { ...renders };
    // A setting that moves nothing in the descriptor (the gain), and a VFO change.
    act(() => eventBus.emit('sdrSettings', { sampleRate: 2_400_000, hfMode: 'auto', gain: 20, capabilities: classic }));
    act(() => eventBus.emit('sdrVfos', { vfos: [{ id: 'A', freqHz: 146e6, mode: 'nfm' }], activeVfoId: 'A' }));
    // Positive control: the session reader woke for both.
    expect(renders.session).toBe(before.session + 2);
    expect(renders.caps).toBe(before.caps);
    // The HF setting moves the ranges: the engine publishes a new descriptor.
    const off = rtlsdrCapabilities(CLASSIC_INFO, { hfMode: 'off' });
    expect(off).not.toBe(classic);
    act(() => eventBus.emit('sdrSettings', { sampleRate: 2_400_000, hfMode: 'off', gain: 20, capabilities: off }));
    expect(renders.caps).toBe(before.caps + 1);
    expect(seen).toBe(off);
  });
});

// --- the validator --------------------------------------------------------

// A deep, unfrozen copy to break one field at a time.
const copy = caps => JSON.parse(JSON.stringify(caps));
const broken = mutate => {
  const caps = copy(RTLSDR_STATIC_CAPABILITIES);
  mutate(caps);
  return caps;
};

describe('validateCapabilities', () => {
  it('accepts the RTL literal, an open V4 and NO_CAPABILITIES', () => {
    expect(validateCapabilities(RTLSDR_STATIC_CAPABILITIES)).toBe(RTLSDR_STATIC_CAPABILITIES);
    expect(() => validateCapabilities(rtlsdrCapabilities(V4_INFO, {}))).not.toThrow();
    expect(() => validateCapabilities(NO_CAPABILITIES)).not.toThrow();
    expect(deepFrozen(NO_CAPABILITIES)).toBe(true);
  });

  it('NO_CAPABILITIES hides every row', () => {
    expect(NO_CAPABILITIES).toMatchObject({
      tunable: false, ranges: [], sampleRates: [], defaultSampleRate: 0,
      gain: { auto: false, manual: null, stages: [] },
      hf: null, biasT: null, bandwidth: null, ppm: false, digitalAgc: false, tcxo: false, tools: {}, playback: null,
    });
  });

  // Each shape names the field the error must name.
  const MALFORMED = [
    ['not an object', () => null, '(root)'],
    ['an array', () => [], '(root)'],
    ['a missing field', c => { delete c.sampleFormat; }, 'sampleFormat'],
    ['an unknown field (a typo hides nothing)', c => { c.sampleRate = 2_400_000; }, '(root).sampleRate'],
    ['an unknown transport', c => { c.transport = 'serial'; }, 'transport'],
    ['an empty label', c => { c.label = ''; }, 'label'],
    ['a range that ends before it starts', c => { c.ranges[0].toHz = c.ranges[0].fromHz - 1; }, 'ranges[0].toHz'],
    ['a range past maxTuneHz', c => { c.ranges.at(-1).toHz = c.maxTuneHz + 1; }, 'ranges[1].toHz'],
    ['an unknown HF path on a range', c => { c.ranges[0].path = 'dongle'; }, 'ranges[0].path'],
    ['rates out of order', c => { c.sampleRates = [2_400_000, 1_024_000]; c.defaultSampleRate = 2_400_000; }, 'sampleRates'],
    ['a default rate not on the list', c => { c.defaultSampleRate = 2_000_000; }, 'defaultSampleRate'],
    ['an unknown sample format', c => { c.sampleFormat = 'u8'; }, 'sampleFormat'],
    ['a manual gain range upside down', c => { c.gain.manual = { minDb: 10, maxDb: 0, stepDb: 1 }; }, 'gain.manual.maxDb'],
    ['two stages with one id', c => { c.gain.stages[1].id = 'lna'; }, 'gain.stages[1].id'],
    ['a stage default outside its range', c => { c.gain.stages[0].defaultValue = 16; }, 'gain.stages[0].defaultValue'],
    ['an empty HF option list', c => { c.hf.options = []; }, 'hf.options'],
    ['an unknown forced bias-T', c => { c.biasT.forced = 'eeprom'; }, 'biasT.forced'],
    ['bandwidth options out of order', c => { c.bandwidth.optionsHz = [0, 2_000_000, 1_000_000]; }, 'bandwidth.optionsHz'],
    ['an unknown tool', c => { c.tools.flash = true; }, 'tools.flash'],
    ['a tool flag that is not true', c => { c.tools.calibrate = false; }, 'tools.calibrate'],
    ['a negative unstable-above rate', c => { c.unstableAboveHz = -1; }, 'unstableAboveHz'],
    ['a non-boolean flag', c => { c.tcxo = 'yes'; }, 'tcxo'],
    ['playback that is not an object', c => { c.playback = true; }, 'playback'],
    ['playback without its seek flag', c => { c.playback = { loop: true, speeds: [1] }; }, 'playback.seek'],
    ['playback speeds out of order', c => { c.playback = { seek: true, loop: false, speeds: [2, 1] }; }, 'playback.speeds'],
    ['an unknown playback field', c => { c.playback = { seek: true, loop: true, speeds: [1], rewind: true }; }, 'playback.rewind'],
  ];

  it.each(MALFORMED)('rejects %s, naming the field', (_name, mutate, field) => {
    const caps = mutate.length === 0 ? mutate() : broken(mutate);
    let error = null;
    try {
      validateCapabilities(caps);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(TypeError);
    expect(error.message.startsWith(`SourceCapabilities.${field}:`)).toBe(true);
  });

  it('has at least twelve malformed shapes', () => {
    expect(MALFORMED.length).toBeGreaterThanOrEqual(12);
  });

  it('freezeCapabilities freezes every level and returns the same object', () => {
    const caps = copy(RTLSDR_STATIC_CAPABILITIES);
    expect(freezeCapabilities(caps)).toBe(caps);
    expect(deepFrozen(caps)).toBe(true);
  });

  it('freezeCapabilities freezes what is inside an already frozen shell', () => {
    const shell = Object.freeze({ ...copy(RTLSDR_STATIC_CAPABILITIES), gain: { auto: true, manual: { minDb: 0, maxDb: 10, stepDb: 1 }, stages: [] } });
    expect(Object.isFrozen(shell.gain)).toBe(false);
    freezeCapabilities(shell);
    expect(deepFrozen(shell)).toBe(true);
  });

  it('a file source\'s playback descriptor passes', () => {
    const file = freezeCapabilities({ ...copy(NO_CAPABILITIES), transport: 'file', playback: { seek: true, loop: true, speeds: [0.5, 1, 2] } });
    expect(() => validateCapabilities(file)).not.toThrow();
  });
});

// --- sample formats -------------------------------------------------------

describe('formats', () => {
  it('RTL cu8 keeps today\'s IQ defaults and size hint', () => {
    expect(defaultIqFormatFor('cu8')).toBe('wav-u8');
    expect(bytesPerSample('cu8')).toBe(2);
    expect(iqFormatsFor('cu8')).toEqual(IQ_FORMATS);
    expect(sigmfDatatype('cu8')).toBe('cu8');
  });

  it('other formats default to SigMF, the container that keeps their every bit, never the u8 writer', () => {
    expect(defaultIqFormatFor('cs8')).toBe('sigmf');
    expect(defaultIqFormatFor('cs16')).toBe('sigmf');
    expect(defaultIqFormatFor('cf32')).toBe('sigmf');
    // The SigMF writer stores ci8 / ci16_le / cf32_le
    // (tests/unit/sdrSigmfFormats.test.js): lossless for every format.
    for (const format of ['cs8', 'cs16', 'cf32']) expect(iqFormatsFor(format)).toEqual(['wav-s16', 'rf64', 'sigmf']);
    expect([bytesPerSample('cs8'), bytesPerSample('cs16'), bytesPerSample('cf32')]).toEqual([2, 4, 8]);
    expect([sigmfDatatype('cs8'), sigmfDatatype('cs16'), sigmfDatatype('cf32')]).toEqual(['ci8', 'ci16_le', 'cf32_le']);
    for (const format of SAMPLE_FORMATS) expect(IQ_FORMATS).toContain(defaultIqFormatFor(format));
  });

  it('bytesPerFrame: what a second of IQ takes in a container, per sample (the size hint)', () => {
    expect(bytesPerFrame('wav-u8', 'cu8')).toBe(2);
    for (const format of SAMPLE_FORMATS) {
      expect(bytesPerFrame('wav-s16', format)).toBe(4);
      expect(bytesPerFrame('rf64', format)).toBe(4);
      // SigMF stores the source's own datatype.
      expect(bytesPerFrame('sigmf', format)).toBe(bytesPerSample(format));
    }
    expect(() => bytesPerFrame('flac', 'cu8')).toThrow(TypeError);
    expect(() => bytesPerFrame('sigmf', 'u8')).toThrow(TypeError);
  });

  it('refuses an unknown format instead of guessing', () => {
    expect(() => bytesPerSample('u8')).toThrow(TypeError);
    expect(() => defaultIqFormatFor(undefined)).toThrow(TypeError);
  });
});

// --- the IqSource base class ---------------------------------------------

describe('IqSource: every default means "this source has none of that"', () => {
  it('describes nothing and refuses what it does not have', async () => {
    const source = new IqSource();
    expect(IqSource.staticCapabilities()).toBe(NO_CAPABILITIES);
    expect(source.capabilities).toBe(NO_CAPABILITIES);
    expect(source.isRunning()).toBe(false);
    for (const call of [
      () => source.start({}), () => source.setFrequency(100e6), () => source.setSampleRate(2.4e6),
      () => source.setGain(null), () => source.setStageGain('lna', 3), () => source.applySetting('biasT', true),
    ]) {
      await expect(call()).rejects.toMatchObject({ name: 'SourceError', code: 'unsupported' });
    }
    await expect(source.stop()).resolves.toBeUndefined();
    expect(source.readStageGains()).toBeNull();
    expect(source.getStats()).toBeNull();
    expect(source.tool('usbTest')).toBeNull();
    expect(source.getFrequency()).toBe(0);
    expect(source.getSampleRate()).toBe(0);
  });

  it('keeps pause tokens like Radio: the last token resumes; nothing streams, so it is always parked', async () => {
    const source = new IqSource();
    const a = source.pauseStreaming();
    const b = source.pauseStreaming();
    expect(typeof a).toBe('symbol');
    expect(source.isStreamPaused()).toBe(true);
    source.resumeStreaming(a);
    expect(source.isStreamPaused()).toBe(true);
    source.resumeStreaming(Symbol('stranger'));
    source.resumeStreaming(b);
    expect(source.isStreamPaused()).toBe(false);
    await expect(source.whenParked()).resolves.toBe(true);
  });

  it('dispatches the radio event shape SdrService.handleRadioEvent reads', () => {
    const source = new IqSource();
    const seen = [];
    source.addEventListener('radio', e => seen.push(e.detail));
    source.emitRadio({ type: 'warning', code: 'tuner-bandwidth-reset' });
    expect(seen).toEqual([{ type: 'warning', code: 'tuner-bandwidth-reset' }]);
  });

  it('a subclass that publishes static capabilities is described by them until it says more', () => {
    class Literal extends IqSource {
      static staticCapabilities() { return RTLSDR_STATIC_CAPABILITIES; }
    }
    expect(new Literal().capabilities).toBe(RTLSDR_STATIC_CAPABILITIES);
  });
});

// --- source errors -----------------------------------------------------------

describe('sourceErrors', () => {
  it('maps every RadioError type to a source code and keeps the cause', () => {
    const table = {
      NoUsbSupport: 'no-transport',
      NoDeviceSelected: 'cancelled',
      DeviceNotFound: 'not-found',
      UnsupportedDevice: 'unknown-hardware',
      UsbTransferError: 'transfer',
      TunerError: 'tuner',
      InvalidParameter: 'invalid',
      DeviceBusy: 'busy',
      DeviceClosed: 'closed',
    };
    for (const [type, code] of Object.entries(table)) {
      const original = new RadioError(`m ${type}`, type);
      const mapped = toSourceError(original);
      expect(mapped, type).toBeInstanceOf(SourceError);
      expect(mapped.code, type).toBe(code);
      expect(mapped.message).toBe(`m ${type}`);
      expect(mapped.cause).toBe(original);
      expect(SOURCE_ERROR_CODES).toContain(code);
    }
    const own = new SourceError('busy', 'held');
    expect(toSourceError(own)).toBe(own);
    expect(toSourceError(new Error('plain')).code).toBe('unknown');
    expect(toSourceError(null).code).toBe('unknown');
    expect(() => new SourceError('nonsense', 'x')).toThrow(TypeError);
  });

  it('transport advice: WinUSB on Windows, the busy kernel driver on Linux, only for a WebUSB open', () => {
    const at = (platform, extra) => transportAdvice('webusb', platform, { duringConnect: true, code: 'transfer', driverId: 'rtlsdr', ...extra });
    expect(at('windows')).toBe('winusb');
    expect(at('linux')).toBe('linux-busy');
    expect(at('linux', { code: 'busy' })).toBe('linux-busy');
    expect(at('mac')).toBeNull();
    expect(at('android')).toBeNull();
    expect(at('windows', { duringConnect: false })).toBeNull();
    expect(at('windows', { code: 'tuner' })).toBeNull();
    // The busy-device copy names the RTL kernel driver: another driver brings
    // its own, and a caller that names no driver gets no RTL advice.
    expect(at('linux', { driverId: 'hackrf' })).toBeNull();
    expect(at('linux', { driverId: undefined })).toBeNull();
    expect(connectErrorFor(RadioError.usbTransferError('claim'), { duringConnect: true, platform: 'linux' }).code).toBe('transfer');
    expect(at('windows', { driverId: 'hackrf' })).toBe('winusb');
    expect(transportAdvice('file', 'windows', { duringConnect: true, code: 'transfer' })).toBeNull();
  });

  // Today's normalizeError, read through the service: each row is a connect
  // that fails at the open (radio.start: the driver advice applies) or after
  // it (a step after start: a stream that died, never the advice), on each
  // platform. connectErrorFor must give the very same { code, detail }.
  describe('connectErrorFor equals SdrService.normalizeError on every row', () => {
    let sdrService;
    let platformFamily;
    let SDR_STATUS;
    const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'ERRORS', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });

    beforeEach(async () => {
      ({ default: sdrService, platformFamily, SDR_STATUS } = await import('@/sdr/SdrService'));
      Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
      ctl.startError = null;
    });
    afterEach(async () => {
      ctl.startError = null;
      await sdrService.disconnect();
      sdrService.profiles.sticks = {};
      sdrService.recordingEngine.disarmSchedule();
      delete navigator.usb;
      delete navigator.userAgentData;
      vi.restoreAllMocks();
    });

    const ERRORS = [
      ['NoUsbSupport', () => RadioError.noUsbSupport()],
      ['UnsupportedDevice', () => RadioError.unsupportedDevice('tuner 0x13')],
      ['UsbTransferError', () => RadioError.usbTransferError('claimInterface', new Error('Access denied'))],
      ['DeviceBusy', () => new RadioError('busy', 'DeviceBusy')],
      ['TunerError', () => RadioError.tunerError('PLL not locked')],
      ['InvalidParameter', () => new RadioError('rate', 'InvalidParameter')],
      ['DeviceClosed', () => new RadioError('closed', 'DeviceClosed')],
      ['DeviceNotFound', () => RadioError.deviceNotFound()],
      ['a duck-typed transfer error', () => Object.assign(new Error('The stream stopped while connecting'), { type: 'UsbTransferError' })],
      ['a plain Error', () => new Error('boom')],
      ['an empty message', () => Object.assign(new Error(''), { type: 'DeviceBusy' })],
      ['a type without a message', () => ({ type: 'UnsupportedDevice' })],
      ['a string', () => 'kaput'],
    ];
    const PLATFORMS = ['Windows', 'Linux', 'macOS', 'Android', 'ChromeOS'];

    it.each(PLATFORMS)('%s', async platform => {
      Object.defineProperty(navigator, 'userAgentData', { value: { platform }, configurable: true });
      vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
      let rows = 0;
      for (const [name, make] of ERRORS) {
        for (const phase of ['open', 'afterStart']) {
          const error = make();
          ctl.startError = phase === 'open' ? error : null;
          vi.spyOn(sdrService, 'ensureAudio').mockImplementation(async () => {
            if (phase === 'afterStart') throw error;
          });
          expect(await sdrService.connect({ ...STICK }), `${name} ${phase}`).toBe(false);
          expect(sdrService.status, `${name} ${phase}`).toBe(SDR_STATUS.ERROR);
          const expected = connectErrorFor(error, { duringConnect: phase === 'open', platform: platformFamily(), driverId: 'rtlsdr' });
          expect(sdrService.error, `${platform} ${name} ${phase}`).toEqual(expected);
          rows += 1;
        }
      }
      expect(rows).toBe(ERRORS.length * 2);
    });

    it('the picker cancels go back to idle, never to an error (isPickerCancel)', async () => {
      vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
      const cancels = [
        RadioError.noDeviceSelected(),
        Object.assign(new Error('No device selected.'), { name: 'NotFoundError' }),
        Object.assign(new Error('Connect cancelled'), { type: 'Cancelled' }),
      ];
      for (const error of cancels) {
        ctl.startError = error;
        expect(isPickerCancel(error)).toBe(true);
        expect(await sdrService.connect({ ...STICK })).toBe(false);
        expect(sdrService.status).toBe(SDR_STATUS.IDLE);
        expect(sdrService.error).toBeNull();
      }
      for (const [, make] of ERRORS) expect(isPickerCancel(make())).toBe(false);
    });

    it('UI codes: the three named ones and transfer for the rest, as the connect card reads them', () => {
      const e = code => connectErrorFor(new SourceError(code, 'x'), { duringConnect: false, platform: 'other' }).code;
      expect(e('no-transport')).toBe('no-usb');
      expect(e('cancelled')).toBe('cancelled');
      expect(e('unknown-hardware')).toBe('unknown-tuner');
      for (const code of SOURCE_ERROR_CODES.filter(c => !['no-transport', 'cancelled', 'unknown-hardware'].includes(c))) {
        expect(e(code), code).toBe('transfer');
      }
      // A driver's own SourceError gets the advice by its code.
      expect(connectErrorFor(new SourceError('busy', 'held'), { duringConnect: true, platform: 'linux', driverId: 'rtlsdr' }))
        .toEqual({ code: 'linux-busy', detail: 'held' });
    });
  });
});

// One card code covers several causes (every
// open, claim or init failure on Windows is the WinUSB advice). The browser
// error class under it goes with the error as `cause`: a fixed word from
// CAUSE_CLASSES (or 'other'), never the message, and no key at all when the
// error carries no cause (the row pins above compare whole objects).
describe('connectErrorFor: the browser error class under the code', () => {
  const dom = (name, message = 'DEVICE TEXT /dev/bus/usb/001/004') => new DOMException(message, name);
  const windows = { duringConnect: true, platform: 'windows', driverId: 'rtlsdr' };

  it.each(CAUSE_CLASSES)('an open that failed with %s: winusb, and the class as cause', name => {
    const error = connectErrorFor(RadioError.usbTransferError('open device', dom(name)), windows);
    expect(error).toEqual({ code: 'winusb', detail: 'USB transfer failed during open device', cause: name });
  });

  it('reads through a second wrap (Radio.start wraps what is not a RadioError, a RadioError wraps the DOMException)', () => {
    const inner = RadioError.usbTransferError('open device', dom('SecurityError'));
    expect(causeClass(RadioError.usbTransferError('start', inner))).toBe('SecurityError');
    expect(causeClass(dom('NetworkError'))).toBe('NetworkError');
  });

  it("a cause outside the list is 'other'; no cause, no key; never the message", () => {
    expect(causeClass(RadioError.usbTransferError('open device', new TypeError('DEVICE TEXT')))).toBe('other');
    expect(causeClass(RadioError.usbTransferError('open device', { name: 'Unable to open /dev/bus/usb/001/004' }))).toBe('other');
    expect(causeClass(new Error('boom'))).toBeNull();
    expect(causeClass('kaput')).toBeNull();
    expect(causeClass(null)).toBeNull();
    // A cause chain that loops ends.
    const loop = { name: 'X' };
    loop.cause = loop;
    expect(causeClass({ cause: loop })).toBe('other');
    // The generic transfer state names the source code it hides (never for
    // a plain transfer, never under the platform advice).
    expect(connectErrorFor(RadioError.tunerError('PLL not locked -- cannot calibrate filter'), { duringConnect: true, platform: 'mac', driverId: 'rtlsdr' }))
      .toEqual({ code: 'transfer', detail: 'Tuner error: PLL not locked -- cannot calibrate filter', sourceCode: 'tuner' });
    expect(connectErrorFor(new TypeError('x is undefined'), windows)).toEqual({ code: 'transfer', detail: 'x is undefined', sourceCode: 'unknown' });
    expect(connectErrorFor(new RadioError('rate', 'InvalidParameter'), windows)).toMatchObject({ code: 'transfer', sourceCode: 'invalid' });
    expect(connectErrorFor(RadioError.usbTransferError('setReg'), { duringConnect: false, platform: 'mac', driverId: 'rtlsdr' })).toEqual({ code: 'transfer', detail: 'USB transfer failed during setReg' });
    expect(connectErrorFor(new SourceError('busy', 'held'), windows)).not.toHaveProperty('sourceCode');
    // The analytics list of what sourceCode may say is exactly the codes
    // the generic state hides.
    const hidden = SOURCE_ERROR_CODES.filter(c => connectErrorFor(new SourceError(c, 'x'), { platform: 'other' }).sourceCode);
    expect([...SDR_TRANSFER_SOURCE_CODES].sort()).toEqual(hidden.sort());
    const plain = connectErrorFor(new SourceError('busy', 'held'), { duringConnect: true, platform: 'linux', driverId: 'rtlsdr' });
    expect(Object.keys(plain).sort()).toEqual(['code', 'detail']);
    const unknown = connectErrorFor(RadioError.unsupportedDevice('no tuner'), windows);
    expect(Object.keys(unknown).sort()).toEqual(['code', 'detail']);
    const named = connectErrorFor(Object.assign(new Error('x'), { type: 'UnsupportedDevice', cause: dom('InvalidStateError') }), windows);
    expect(named).toMatchObject({ code: 'unknown-tuner', cause: 'InvalidStateError' });
    expect(JSON.stringify(connectErrorFor(RadioError.usbTransferError('open device', dom('NetworkError')), windows).cause)).not.toMatch(/DEVICE TEXT/);
  });
});
