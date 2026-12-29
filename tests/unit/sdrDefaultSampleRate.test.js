// App code (not a port). The rate a user actually gets (a report:
// "the default sample rate is still not 1.8 MS/s"): a stick never seen opens
// at 1.8 MS/s, and a profile stored before the default moved that
// still holds the OLD factory default, 2.4 MS/s, moves to 1.8 MS/s once. A
// rate the user chose (any other legacy rate, or any rate in a profile
// written since, which carries the rate-default marker) stays.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/sdr/radio/radio.js', async () => {
  const fake = await import('./helpers/fakeSdrRadio.js');
  return { Radio: fake.Radio, radios: fake.radios };
});
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: sdrService } = await import('@/sdr/SdrService');
const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: config } = await import('@/const/config');

const BLOG_V4 = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'V4-1', manufacturerName: 'RTLSDRBlog', productName: 'Blog V4' });
const R820T = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'R820T-1', manufacturerName: 'Realtek', productName: 'RTL2838UHIDIR' });
const keyOf = stick => `${stick.vendorId}:${stick.productId}:${stick.serialNumber}`;
const DEFAULT = 1_800_000;
const OLD_DEFAULT = 2_400_000;

beforeEach(() => {
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  window.localStorage.clear();
  sdrService.profiles.sticks = {};
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  window.localStorage.clear();
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('a stick never seen', () => {
  it.each([['Blog V4', BLOG_V4], ['R820T', R820T]])('%s opens at 1.8 MS/s', async (_name, stick) => {
    expect(await sdrService.connect({ ...stick })).toBe(true);
    expect(sdrService.capabilities.sampleRates).toContain(DEFAULT);
    expect(sdrService.capabilities.defaultSampleRate).toBe(DEFAULT);
    expect(sdrService.settings.sampleRate).toBe(DEFAULT);
    expect(radios.at(-1).sampleRate).toBe(DEFAULT);
    expect(sdrService.snapshotSettings().sampleRate).toBe(DEFAULT);
  });

  it('the connect card preselects 1.8 MS/s for it', () => {
    expect(sdrService.storedSampleRate(BLOG_V4)).toBeNull();
    expect(config.sdr.defaultSampleRate).toBe(DEFAULT);
  });
});

describe('a profile stored before the default moved', () => {
  it('holding the old factory default (2.4 MS/s) opens at 1.8 MS/s', async () => {
    sdrService.profiles.sticks[keyOf(BLOG_V4)] = { sampleRate: OLD_DEFAULT, gainMode: 'auto', vfos: [{ freqHz: 145_500_000, mode: 'nfm' }] };
    expect(sdrService.storedSampleRate(BLOG_V4)).toBe(DEFAULT);
    expect(await sdrService.connect({ ...BLOG_V4 })).toBe(true);
    expect(sdrService.settings.sampleRate).toBe(DEFAULT);
    expect(radios.at(-1).sampleRate).toBe(DEFAULT);
    // The rest of the profile is untouched.
    expect(sdrService.getActiveVfo().freqHz).toBe(145_500_000);
  });

  it('holding any other rate keeps it (the user chose it)', async () => {
    sdrService.profiles.sticks[keyOf(R820T)] = { sampleRate: 2_048_000 };
    expect(sdrService.storedSampleRate(R820T)).toBe(2_048_000);
    expect(await sdrService.connect({ ...R820T })).toBe(true);
    expect(sdrService.settings.sampleRate).toBe(2_048_000);
  });
});

describe('a profile written since', () => {
  it('carries the marker, so 2.4 MS/s chosen later survives a reconnect', async () => {
    expect(await sdrService.connect({ ...BLOG_V4 })).toBe(true);
    expect(await sdrService.setSampleRate(OLD_DEFAULT)).toBe(true);
    expect(sdrService.settings.sampleRate).toBe(OLD_DEFAULT);
    await sdrService.disconnect();
    const saved = JSON.parse(window.localStorage.getItem(config.sdr.settingsStorageKey)).sticks[keyOf(BLOG_V4)];
    expect(saved.sampleRate).toBe(OLD_DEFAULT);
    expect(sdrService.storedSampleRate(BLOG_V4)).toBe(OLD_DEFAULT);
    expect(await sdrService.connect({ ...BLOG_V4 })).toBe(true);
    expect(sdrService.settings.sampleRate).toBe(OLD_DEFAULT);
  });
});

describe('migrateLegacyRate (the rule)', async () => {
  const { migrateLegacyRate, RTLSDR_LEGACY_DEFAULT_SAMPLE_RATE } = await import('@/sdr/sources/rtlsdr/rtlsdrSettings.js');
  it('moves only an unmarked profile holding the old default', () => {
    expect(RTLSDR_LEGACY_DEFAULT_SAMPLE_RATE).toBe(OLD_DEFAULT);
    expect(migrateLegacyRate({ sampleRate: OLD_DEFAULT }).sampleRate).toBe(DEFAULT);
    expect(migrateLegacyRate({ sampleRate: '2400000' }).sampleRate).toBe(DEFAULT);
    expect(migrateLegacyRate({ sampleRate: OLD_DEFAULT, profileVersion: 1 }).sampleRate).toBe(DEFAULT);
    for (const stored of [{ sampleRate: OLD_DEFAULT, profileVersion: 2 }, { sampleRate: 2_048_000 }, { sampleRate: null }, {}]) {
      expect(migrateLegacyRate(stored)).toBe(stored);
    }
    for (const stored of [undefined, null, 'profile', 42]) expect(migrateLegacyRate(stored)).toBe(stored);
  });

  it('never mutates the stored profile', () => {
    const stored = Object.freeze({ sampleRate: OLD_DEFAULT, ppm: 3 });
    expect(migrateLegacyRate(stored)).toEqual({ sampleRate: DEFAULT, ppm: 3 });
  });
});
