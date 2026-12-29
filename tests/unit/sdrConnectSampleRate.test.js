// App code (not a port). The connect card hands the chosen
// sample rate to connect(), and the stick opens at it (the per-stick profile
// is loaded first, so the choice wins over what the profile stored). A rate
// the source does not offer is ignored: the profile's own stays. The stored
// profile is a marked one (profileVersion 2), so its 2.4 MS/s is the user's
// (an unmarked 2.4 MS/s is the old default: sdrDefaultSampleRate.test.js).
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

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'RATE-1', productName: 'RTL2838UHIDIR', manufacturerName: 'Realtek' });
const keyOf = stick => `${stick.vendorId}:${stick.productId}:${stick.serialNumber}`;

beforeEach(() => {
  Object.defineProperty(navigator, 'usb', { value: { getDevices: async () => [] }, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
  sdrService.profiles.sticks[keyOf(STICK)] = { vfos: [{ freqHz: 100_000_000, mode: 'wfm' }], sampleRate: 2_400_000, profileVersion: 2 };
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  delete navigator.usb;
  vi.restoreAllMocks();
});

describe('connect({ sampleRate })', () => {
  it('opens the stick at the rate the connect card chose', async () => {
    expect(await sdrService.connect({ ...STICK }, { sampleRate: 1_800_000 })).toBe(true);
    expect(sdrService.settings.sampleRate).toBe(1_800_000);
    expect(radios.at(-1).sampleRate).toBe(1_800_000);
  });

  it('ignores a rate the source does not offer and keeps the profile\'s', async () => {
    expect(await sdrService.connect({ ...STICK }, { sampleRate: 123_456 })).toBe(true);
    expect(sdrService.settings.sampleRate).toBe(2_400_000);
  });
});

describe('storedSampleRate', () => {
  it('reads the rate a known stick\'s profile holds, null for a new stick', () => {
    expect(sdrService.storedSampleRate(STICK)).toBe(2_400_000);
    expect(sdrService.storedSampleRate({ ...STICK, serialNumber: 'NEW' })).toBeNull();
  });
});
