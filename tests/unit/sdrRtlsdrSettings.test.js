// App code (not a port). The device abstraction: the RTL stick's
// hardware settings (defaults and the sanitisers loadProfile runs on them,
// the pre-HF-select `directSampling` migration included) and its identity
// (the device info connect builds, the paired-list entry, the hard-wired
// bias-T), moved out of SdrService as pure functions. Golden tables run
// every stored shape and every identity through BOTH the live service and
// the new functions. The service calls these functions now, so those
// comparisons check the wiring; the rules themselves are pinned by the
// recorded table (tests/unit/fixtures/sdrRtlsdrSettings.golden.json, "every
// stored shape loads as it did before the delegation", which says how to re-record it)
// and by the written-out IDENTITY rows.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import config from '@/const/config';
import { TUNER_BW_OPTIONS_HZ } from '@/sdr/tuning';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';
import { HARDWARE_DEFAULTS, HARDWARE_KEYS, sanitizeHardware } from '@/sdr/sources/rtlsdr/rtlsdrSettings.js';
import {
  RTLSDR_FALLBACK_LABEL, describeDevice, detectBiasTForced, pairedEntry, pairedRow, preStartDeviceInfo, tunerNameOf, usbDeviceKey,
} from '@/sdr/sources/rtlsdr/rtlsdrIdentity.js';

// The engine's Radio, faked as in sdrFollowCentre.test.js, with a tuner the
// test picks (a name, none, one whose self-description throws) and a hook
// into start(), where the pre-start identity is still in place.
const ctl = vi.hoisted(() => ({ tuner: { name: 'R820T' }, onStart: null }));
vi.mock('@/sdr/radio/radio.js', async () => {
  const fake = await import('./helpers/fakeSdrRadio.js');
  class Radio extends fake.Radio {
    async start(device, options) {
      ctl.onStart?.();
      return super.start(device, options);
    }
    getDevice() {
      const base = super.getDevice();
      const spec = ctl.tuner;
      let tuner = null;
      if (spec === 'throws') tuner = { constructor: { getInfo: () => { throw new Error('no info'); } } };
      else if (spec === 'noInfo') tuner = { constructor: { getInfo: () => null } };
      else if (spec) tuner = { constructor: { getInfo: () => ({ name: spec.name }) } };
      return { ...base, getTuner: () => tuner };
    }
  }
  return { Radio, radios: fake.radios };
});
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: sdrService, detectBiasTForced: serviceDetectBiasTForced } = await import('@/sdr/SdrService');
const { default: eventBus } = await import('@/class/EventBus');

const pick = (obj, keys) => Object.fromEntries(keys.map(k => [k, obj[k]]));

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
    { filtBw: 3, filtCode: 6, hpf: 11, lowHz: 600_000, highHz: 6_600_000, low1Hz: 900_000, high1Hz: 6_300_000, lowOpen: false, highOpen: false, plateauDb: 0, rangeDb: 25 },
    { filtBw: 1, filtCode: 4, hpf: 5, lowHz: 3_000_000, highHz: 4_100_000, low1Hz: 3_200_000, high1Hz: 3_900_000, lowOpen: false, highOpen: false, plateauDb: 0, rangeDb: 24, extra: 'dropped' },
  ],
  warnings: ['lo-limit', 7],
});

// Every stored shape loadProfile meets: none, empty, complete, legacy
// (directSampling only), damaged in each hardware field, nulls, strings,
// a table of a newer schema kept as it is.
const STORED = {
  'no profile': undefined,
  'an empty profile': {},
  'a full valid profile': {
    sampleRate: 1_024_000, gainMode: 'manual', gain: 20.7, stageGain: { lna: 3, mixer: 4, vga: 5 }, hfMode: 'directQ',
    ppm: -12, tunerBandwidth: 1_500_000, tunerFilterCal: TABLE, rtlAgc: true, offsetTuning: true, biasTConfirmed: true,
  },
  'a rate within 1 Hz of a listed one': { sampleRate: 2_400_000.4 },
  'a rate the stick does not offer': { sampleRate: 2_000_000 },
  'a rate as a string': { sampleRate: '2400000' },
  'a null rate': { sampleRate: null },
  // Since the rate migration (2026-11-04): a profile saved since carries
  // profileVersion 2, and its 2.4 MS/s is the user's; unmarked, it is the
  // old factory default and loads as 1.8 MS/s (the two rows above).
  'a marked rate within 1 Hz of a listed one': { sampleRate: 2_400_000.4, profileVersion: 2 },
  'a marked rate as a string': { sampleRate: '2400000', profileVersion: 2 },
  'an unmarked rate other than the old default': { sampleRate: 2_048_000 },
  'an unknown gain mode': { gainMode: 'agc', gain: 'loud' },
  'a null gain mode': { gainMode: null },
  'stages at the bounds': { stageGain: { lna: 15, mixer: 0, vga: 15 } },
  'stages at the other bounds': { stageGain: { lna: 0, mixer: 15, vga: 0 } },
  'a stage out of range': { stageGain: { lna: 16, mixer: 4, vga: 5 } },
  'a negative stage': { stageGain: { lna: 1, mixer: -1, vga: 5 } },
  'a fractional stage': { stageGain: { lna: 1, mixer: 2, vga: 1.5 } },
  'a stage as a string': { stageGain: { lna: '5', mixer: 2, vga: 3 } },
  'a missing stage': { stageGain: { lna: 1, mixer: 2 } },
  'an extra stage key': { stageGain: { lna: 1, mixer: 2, vga: 3, amp: 1 } },
  'null stages': { stageGain: null },
  'stages as an array': { stageGain: [1, 2, 3] },
  'each HF mode': null, // expanded below
  'legacy directSampling i': { directSampling: 'i' },
  'legacy directSampling q': { directSampling: 'q' },
  'legacy directSampling off': { directSampling: 'off' },
  'legacy directSampling garbage': { directSampling: 'x' },
  'an unknown HF mode over a legacy branch': { hfMode: 'bogus', directSampling: 'q' },
  'an unknown HF mode over legacy off': { hfMode: 'bogus', directSampling: 'off' },
  'an unknown HF mode over a garbage branch': { hfMode: 7, directSampling: 'x' },
  'an unknown HF mode and no branch': { hfMode: 'AUTO' },
  'a null HF mode': { hfMode: null, directSampling: 'i' },
  'a valid HF mode beats the legacy field': { hfMode: 'off', directSampling: 'q' },
  'a tuner bandwidth not offered': { tunerBandwidth: 1_234_567 },
  'a tuner bandwidth as a string': { tunerBandwidth: '1500000' },
  'a damaged filter table': { tunerFilterCal: { v: 1, algo: 1, tuner: 'R820T' } },
  'a filter table of a newer schema': { tunerFilterCal: { v: 9, algo: 1, whatever: [1, 2] } },
  'a filter table of a newer method': { tunerFilterCal: { v: 1, algo: 4 } },
  'a filter table as an array': { tunerFilterCal: [TABLE] },
  'a filter table as a string': { tunerFilterCal: 'table' },
  'flags of the wrong type': { offsetTuning: 'yes', biasTConfirmed: 1, rtlAgc: 'on', ppm: 'abc' },
  'null flags': { offsetTuning: null, biasTConfirmed: null, rtlAgc: null, ppm: null, gain: null },
  'a profile that is a string': 'profile',
  'a profile that is a number': 42,
  'a profile that is null': null,
  'unrelated fields only': { colourMap: 'viridis', vfos: [], converterOffsetMhz: 5 },
};
for (const mode of ['auto', 'directI', 'directQ', 'converter', 'off']) STORED[`HF mode ${mode}`] = { hfMode: mode };
delete STORED['each HF mode'];

// The recorded table of loadProfile's outputs (see the test that reads it).
const SETTINGS_GOLDEN = path.join(process.cwd(), 'tests/unit/fixtures/sdrRtlsdrSettings.golden.json');
const RECORD = process.env.SDR_GOLDEN_RECORD === '1';

const KEY = '3034:10296:HARDWARE';
const USB_FOR_KEY = Object.freeze({ vendorId: 3034, productId: 10296, serialNumber: 'HARDWARE' });

// What loadProfile touches, put back after each test.
const FIELDS = ['settings', 'deviceInfo', 'activeVfoId', 'profileKey', 'lastProfileKey', 'basicMode'];
const saved = {};
beforeEach(() => {
  for (const field of FIELDS) saved[field] = sdrService[field];
  saved.vfos = JSON.stringify(sdrService.vfos);
  ctl.tuner = { name: 'R820T' };
  ctl.onStart = null;
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.recordingEngine.disarmSchedule();
  for (const field of FIELDS) sdrService[field] = saved[field];
  sdrService.vfos = JSON.parse(saved.vfos);
  delete navigator.usb;
  window.localStorage.removeItem(config.sdr.pairedStorageKey);
  vi.restoreAllMocks();
});

describe('sanitizeHardware gives what loadProfile gives', () => {
  it('the defaults are a new stick\'s profile', () => {
    delete sdrService.profiles.sticks[KEY];
    sdrService.loadProfile({ ...USB_FOR_KEY });
    expect(HARDWARE_DEFAULTS).toEqual(pick(sdrService.settings, HARDWARE_KEYS));
    expect(Object.isFrozen(HARDWARE_DEFAULTS) && Object.isFrozen(HARDWARE_DEFAULTS.stageGain)).toBe(true);
    // The stage defaults are the capabilities' too.
    expect(HARDWARE_DEFAULTS.stageGain).toEqual(Object.fromEntries(RTLSDR_STATIC_CAPABILITIES.gain.stages.map(s => [s.id, s.defaultValue])));
    expect(HARDWARE_DEFAULTS.sampleRate).toBe(config.sdr.defaultSampleRate);
    // 1.8 MS/s, measured stable on the real stick (2.4 dropped).
    expect(HARDWARE_DEFAULTS.sampleRate).toBe(1_800_000);
  });

  // Measured on the real stick 2026-10-16,
  // the ADC
  // clips from 20.7 dB of manual gain near a strong FM station, and the old
  // default of 38.6 dB clipped 74 % of the samples. A new stick's manual
  // gain starts one tuner step below the first clipping one.
  // With the software IF VGA loop
  // the tuner AGC clipped 0 % on the real stick, so a new stick starts in
  // Auto again; 19.7 dB is the manual gain it has when the user picks
  // Manual. A stored profile keeps the mode it has.
  it('a new stick\'s gain is Auto, its manual gain 19.7 dB; a stored mode is kept', () => {
    expect(HARDWARE_DEFAULTS.gain).toBe(19.7);
    expect(HARDWARE_DEFAULTS.gainMode).toBe('auto');
    delete sdrService.profiles.sticks[KEY];
    sdrService.loadProfile({ ...USB_FOR_KEY });
    expect(sdrService.settings.gainMode).toBe('auto');
    expect(sdrService.settings.gain).toBe(19.7);
    // A gain the user chose is theirs: a stored profile keeps it, Manual included.
    expect(sanitizeHardware({ gainMode: 'manual', gain: 38.6 })).toMatchObject({ gainMode: 'manual', gain: 38.6 });
    expect(sanitizeHardware({ gainMode: 'auto' }).gainMode).toBe('auto');
    // A damaged mode is the new stick's.
    expect(sanitizeHardware({ gainMode: 'agc' }).gainMode).toBe('auto');
  });

  it.each(Object.entries(STORED))('%s', (_name, stored) => {
    if (stored === undefined) delete sdrService.profiles.sticks[KEY];
    else sdrService.profiles.sticks[KEY] = stored;
    sdrService.loadProfile({ ...USB_FOR_KEY });
    const service = pick(sdrService.settings, HARDWARE_KEYS);
    expect(sanitizeHardware(stored)).toEqual(service);
    // The capabilities of an open stick sanitise the same way (rates, stages and widths are the RTL's).
    expect(sanitizeHardware(stored, rtlsdrCapabilities({ label: 'Blog V4', manufacturer: 'RTLSDRBlog', tuner: 'R828D' }, {}))).toEqual(service);
    // A Blog V4L's too: its stored HF mode is kept as it is (the HF rules read it as off, rtlsdrPaths.js#hfRuleSettings).
    expect(sanitizeHardware(stored, rtlsdrCapabilities({ label: 'Blog V4L', manufacturer: 'RTLSDRBlog', tuner: 'R828S' }, {}))).toEqual(service);
  });

  // loadProfile runs sanitizeHardware itself, so the comparison
  // above checks the wiring (the hardware keys merged over the generic
  // defaults) and no longer the rules. This test pins the rules: every
  // stored shape's hardware settings (and the converter offset beside them)
  // as SdrService's loadProfile gave them before the delegation
  // (2026-10-16, after the migration fix), written out per row
  // in tests/unit/fixtures/sdrRtlsdrSettings.golden.json, so a failure
  // names the stored shape and shows the cell. A change here is a
  // behaviour change of the profile loader, never a refactor.
  //
  // To change it on purpose: re-record with
  //   SDR_GOLDEN_RECORD=1 TZ=UTC yarn vitest run tests/unit/sdrRtlsdrSettings.test.js
  // then check that only the rows and keys the change moves changed (diff
  // the file against its previous copy).
  // A new stored shape adds a row: first confirm the old rows still pass,
  // then add it to STORED and record.
  it('every stored shape loads as it did before the delegation (the recorded table)', () => {
    const actual = {};
    for (const [name, stored] of Object.entries(STORED)) {
      if (stored === undefined) delete sdrService.profiles.sticks[KEY];
      else sdrService.profiles.sticks[KEY] = stored;
      sdrService.loadProfile({ ...USB_FOR_KEY });
      actual[name] = pick(sdrService.settings, [...HARDWARE_KEYS, 'converterOffsetMhz']);
    }
    if (RECORD) {
      writeFileSync(SETTINGS_GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
      return;
    }
    const recorded = JSON.parse(readFileSync(SETTINGS_GOLDEN, 'utf8'));
    for (const [name, row] of Object.entries(actual)) expect(row, name).toEqual(recorded[name]);
    expect(Object.keys(recorded).sort()).toEqual(Object.keys(actual).sort());
  });

  // A profile from before the HF select stored only the
  // sampling branch (and no hfMode); it migrates. A stored hfMode, valid,
  // wins over the old field; an unknown one migrates too.
  it('migrates a pre-HF-select profile from its directSampling branch', () => {
    const cases = [
      [{ directSampling: 'i' }, 'directI'],
      [{ directSampling: 'q' }, 'directQ'],
      [{ directSampling: 'off' }, 'off'],
      [{ directSampling: 'x' }, 'auto'],
      [{}, 'auto'],
      [undefined, 'auto'],
      [{ hfMode: 'converter', directSampling: 'q' }, 'converter'],
      [{ hfMode: 'bogus', directSampling: 'q' }, 'directQ'],
      [{ hfMode: null, directSampling: 'i' }, 'directI'],
    ];
    for (const [stored, hfMode] of cases) {
      expect(sanitizeHardware(stored).hfMode, JSON.stringify(stored)).toBe(hfMode);
      if (stored === undefined) delete sdrService.profiles.sticks[KEY];
      else sdrService.profiles.sticks[KEY] = stored;
      sdrService.loadProfile({ ...USB_FOR_KEY });
      expect(sdrService.settings.hfMode, `service ${JSON.stringify(stored)}`).toBe(hfMode);
    }
  });

  it('never hands back the shared defaults to be mutated, and never mutates what was stored', () => {
    const stored = { stageGain: { lna: 1, mixer: 2, vga: 3 }, tunerFilterCal: { ...TABLE } };
    const before = JSON.stringify(stored);
    const out = sanitizeHardware(stored);
    expect(JSON.stringify(stored)).toBe(before);
    expect(out.stageGain).not.toBe(stored.stageGain);
    expect(sanitizeHardware(undefined).stageGain).not.toBe(HARDWARE_DEFAULTS.stageGain);
    expect(Object.isFrozen(sanitizeHardware(undefined).stageGain)).toBe(false);
  });

  it('reads rates, widths and stages from the capabilities it is given', () => {
    const caps = {
      ...RTLSDR_STATIC_CAPABILITIES,
      sampleRates: [1_000_000, 2_000_000],
      defaultSampleRate: 1_000_000,
      bandwidth: { optionsHz: [0, 1_234_567] },
      gain: { ...RTLSDR_STATIC_CAPABILITIES.gain, stages: [{ id: 'amp', labelKey: 'x', kind: 'toggle', min: 0, max: 1, step: 1, defaultValue: 0 }] },
    };
    expect(sanitizeHardware({ sampleRate: 2_000_000, tunerBandwidth: 1_234_567, stageGain: { amp: 1 } }, caps))
      .toMatchObject({ sampleRate: 2_000_000, tunerBandwidth: 1_234_567, stageGain: { amp: 1 } });
    expect(sanitizeHardware({ sampleRate: 2_400_000, tunerBandwidth: 1_500_000, stageGain: { amp: 2 } }, caps))
      .toMatchObject({ sampleRate: 1_000_000, tunerBandwidth: 0, stageGain: { amp: 0 } });
    // No bandwidth row: auto only.
    expect(sanitizeHardware({ tunerBandwidth: 1_500_000 }, { ...caps, bandwidth: null }).tunerBandwidth).toBe(0);
    expect(TUNER_BW_OPTIONS_HZ).toContain(1_500_000);
  });
});

describe('the RTL identity gives what connect, the paired list and recordPaired give', () => {
  const STICKS = {
    'a classic stick': { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000001', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' },
    'a Blog V4': { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000002', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' },
    'a Blog V4L': { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000004', productName: 'Blog V4L', manufacturerName: 'RTLSDRBlog' },
    'a SMArTee': { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'SMART', productName: 'NESDR SMArTee v2', manufacturerName: 'Nooelec' },
    'no strings at all': { vendorId: 0x0bda, productId: 0x2832 },
    'empty strings': { vendorId: 0x0bda, productId: 0x2838, serialNumber: '', productName: '', manufacturerName: '' },
    'a null serial': { vendorId: 0x0bda, productId: 0x2838, serialNumber: null, productName: 'RTL2832U', manufacturerName: 'Generic' },
  };
  const TUNERS = { R820T: { name: 'R820T' }, R828D: { name: 'R828D' }, 'no tuner': null, 'a tuner whose description throws': 'throws', 'a tuner with no description': 'noInfo' };
  // What connect gave each stick before it delegated describeDevice
  // (2026-10-16), written out: since then the service calls the functions
  // compared below, so these literals are what pins the rules. `tuner` is
  // the tuner's own name, null when it has none or cannot say.
  const IDENTITY = {
    'a classic stick': { label: 'RTL2838UHIDIR', manufacturer: 'Realtek', serialNumber: '00000001', biasTForced: null },
    'a Blog V4': { label: 'Blog V4', manufacturer: 'RTLSDRBlog', serialNumber: '00000002', biasTForced: null },
    'a Blog V4L': { label: 'Blog V4L', manufacturer: 'RTLSDRBlog', serialNumber: '00000004', biasTForced: null },
    'a SMArTee': { label: 'NESDR SMArTee v2', manufacturer: 'Nooelec', serialNumber: 'SMART', biasTForced: 'hardwired' },
    'no strings at all': { label: 'RTL-SDR', manufacturer: null, serialNumber: null, biasTForced: null },
    'empty strings': { label: 'RTL-SDR', manufacturer: null, serialNumber: '', biasTForced: null },
    'a null serial': { label: 'RTL2832U', manufacturer: 'Generic', serialNumber: null, biasTForced: null },
  };
  const TUNER_NAMES = { R820T: 'R820T', R828D: 'R828D', 'no tuner': null, 'a tuner whose description throws': null, 'a tuner with no description': null };
  // The Blog V4L's R828S answers like an R820T: its identity names it R828S (2026-11-03).
  const tunerNameFor = (stickName, tunerName) => (stickName === 'a Blog V4L' && TUNER_NAMES[tunerName] === 'R820T' ? 'R828S' : TUNER_NAMES[tunerName]);

  beforeEach(() => {
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
    vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  });

  it('detectBiasTForced is the service\'s', () => {
    const cases = [
      ['Nooelec', 'NESDR SMArTee'], ['nooelec', 'smartee xtr'], ['NOOELEC INC', 'SMArTee v2'], ['Nooelec', 'NESDR SMArt v5'],
      ['RTLSDRBlog', 'Blog V4'], [null, 'SMArTee'], ['Nooelec', null], [undefined, undefined], ['', ''],
    ];
    for (const [maker, product] of cases) {
      expect(detectBiasTForced(maker, product), `${maker} ${product}`).toBe(serviceDetectBiasTForced(maker, product));
    }
  });

  for (const [stickName, stick] of Object.entries(STICKS)) {
    for (const [tunerName, tuner] of Object.entries(TUNERS)) {
      for (const basicMode of [false, true]) {
        it(`${stickName}, ${tunerName}${basicMode ? ', basic mode' : ''}`, async () => {
          ctl.tuner = tuner;
          let preStart = null;
          // The capabilities the panels last saw before start: through
          // STARTING (~650 ms on a real stick, a Reconnect too) they must
          // already say who is opening (a SMArTee's hard-wired bias-T).
          let lastPublished = null;
          let publishedAtStart = null;
          const onSettings = snapshot => { lastPublished = snapshot.capabilities; };
          ctl.onStart = () => { preStart = sdrService.deviceInfo; publishedAtStart = lastPublished; };
          eventBus.on('sdrSettings', onSettings);
          try {
            expect(await sdrService.connect({ ...stick }, { basicMode })).toBe(true);
          } finally {
            eventBus.off('sdrSettings', onSettings);
          }
          expect(publishedAtStart?.biasT.forced).toBe(IDENTITY[stickName].biasTForced);
          expect(publishedAtStart?.label).toBe(IDENTITY[stickName].label);
          // Before start: the strings only, no tuner.
          expect({ ...preStartDeviceInfo(stick), driverId: 'rtlsdr' }).toEqual(preStart);
          // After start: the tuner's own name; basic mode only when no tuner came up.
          expect(sdrService.basicMode).toBe(basicMode && !tuner);
          const radio = sdrService.getRadio();
          // The service stamps the driver on every identity (memory only).
          expect({ ...describeDevice(stick, { tuner: tunerNameOf(radio), basicMode: sdrService.basicMode }), driverId: 'rtlsdr' }).toEqual(sdrService.deviceInfo);
          const usb = { vendorId: stick.vendorId, productId: stick.productId };
          expect(preStart).toEqual({ ...usb, ...IDENTITY[stickName], tuner: null, basicMode: false, driverId: 'rtlsdr' });
          expect(sdrService.deviceInfo).toEqual({ ...usb, ...IDENTITY[stickName], tuner: tunerNameFor(stickName, tunerName), basicMode: basicMode && !tuner, driverId: 'rtlsdr' });
          // The paired list entry recordPaired stored.
          const stored = JSON.parse(window.localStorage.getItem(config.sdr.pairedStorageKey)).sticks[0];
          expect(pairedEntry(stick, tunerNameOf(radio), new Date())).toEqual(stored);
          expect(usbDeviceKey(stick)).toBe(sdrService.profileKey);
        });
      }
    }
  }

  it('tunerNameOf reads nothing from a radio without a device or a tuner', () => {
    expect(tunerNameOf({ getDevice: () => null })).toBeNull();
    expect(tunerNameOf({ getDevice: () => ({ getTuner: () => null }) })).toBeNull();
    expect(tunerNameOf(null)).toBeNull();
  });

  it('pairedRow is a getPairedDevices row: the browser\'s strings first, then what was stored', async () => {
    const granted = Object.values(STICKS);
    const remembered = [
      { vendorId: 0x0bda, productId: 0x2832, serialNumber: null, label: 'Kept label', tuner: 'R820T', lastUsed: '2026-10-01' },
      { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000002', label: 'Old V4', tuner: 'R828D', lastUsed: '2026-09-01' },
      { vendorId: 0x0bda, productId: 0x2838, serialNumber: '', label: '', tuner: null, lastUsed: null },
    ];
    window.localStorage.setItem(config.sdr.pairedStorageKey, JSON.stringify({ sticks: remembered }));
    Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => granted }, configurable: true });
    const rows = await sdrService.getPairedDevices();
    expect(rows).toHaveLength(granted.length);
    const byKey = new Map(remembered.map(s => [usbDeviceKey(s), s]));
    granted.forEach((device, i) => {
      // Each row also carries the driver that claims it, derived, never stored.
      expect({ ...pairedRow(device, byKey.get(usbDeviceKey(device))), driverId: 'rtlsdr' }).toEqual(rows[i]);
    });
    expect(rows.find(r => r.vendorId === 0x0bda && r.productId === 0x2832).label).toBe('Kept label');
    expect(RTLSDR_FALLBACK_LABEL).toBe('RTL-SDR');
  });
});
