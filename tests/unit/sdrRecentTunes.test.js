import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';

// The recent frequencies the keypad, the VFO
// field's typed entry and ⌘K remember. Global like bookmarks, stored in the
// settings key at once, sanitised on load. The engine's Radio is faked as in
// sdrSessionSeams.test.js. The fresh-load cases call vi.resetModules(), after
// which a connect of the long-lived service imports a second fake radio
// module: so no case here reads the fake's `radios` list (connect is all the
// stick cases need).
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { default: sdrService, MAX_RECENT_TUNES } = await import('@/sdr/SdrService');

const SETTINGS_KEY = 'ats-mini-sdr-settings';
const STICK_A = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'RECENT-A', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const STICK_B = Object.freeze({ ...STICK_A, serialNumber: 'RECENT-B' });

const stored = () => JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? 'null');

async function freshLoad(file) {
  if (file !== undefined) localStorage.setItem(SETTINGS_KEY, JSON.stringify(file));
  vi.resetModules();
  const { default: fresh } = await import('@/sdr/SdrService');
  return fresh;
}

const FIRST_VFOS = JSON.stringify(sdrService.vfos);
const FIRST_ACTIVE = sdrService.activeVfoId;

beforeEach(() => {
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  delete sdrService.profiles.recentTunes;
  sdrService.recentTunes = [];
  sdrService.vfos = JSON.parse(FIRST_VFOS);
  sdrService.activeVfoId = FIRST_ACTIVE;
  delete navigator.usb;
  localStorage.removeItem(SETTINGS_KEY);
  vi.restoreAllMocks();
});

describe('rememberRecentTune', () => {
  it('keeps the newest six of seven, newest first', () => {
    expect(MAX_RECENT_TUNES).toBe(6);
    const tunes = [
      [145_500_000, 'nfm'], [7_074_000, 'usb'], [98_800_000, 'wfm'], [121_500_000, 'am'],
      [156_800_000, 'nfm'], [433_920_000, 'nfm'], [14_070_000, 'usb'],
    ];
    for (const [hz, mode] of tunes) sdrService.rememberRecentTune(hz, mode);
    expect(sdrService.recentTunes).toEqual(
      tunes.slice(1).reverse().map(([freqHz, mode]) => ({ freqHz, mode })),
    );
  });

  it('a repeated frequency moves to the front with its new mode, never twice', () => {
    sdrService.rememberRecentTune(145_500_000, 'nfm');
    sdrService.rememberRecentTune(7_074_000, 'usb');
    sdrService.rememberRecentTune(145_500_000, 'am');
    expect(sdrService.recentTunes).toEqual([
      { freqHz: 145_500_000, mode: 'am' },
      { freqHz: 7_074_000, mode: 'usb' },
    ]);
  });

  it('refuses what a stored list would drop, and changes nothing then', () => {
    sdrService.rememberRecentTune(145_500_000, 'nfm');
    const before = localStorage.getItem(SETTINGS_KEY);
    for (const [hz, mode] of [[Number.NaN, 'nfm'], [0, 'nfm'], [-1, 'nfm'], [2_000_000_001, 'nfm'], [145_000_000, 'bogus'], ['145000000', 'nfm']]) {
      expect(sdrService.rememberRecentTune(hz, mode)).toBeNull();
    }
    expect(sdrService.recentTunes).toEqual([{ freqHz: 145_500_000, mode: 'nfm' }]);
    expect(localStorage.getItem(SETTINGS_KEY)).toBe(before);
  });

  it('publishes the list in the settings snapshot, as a copy', () => {
    const seen = [];
    const listener = s => seen.push(s.recentTunes);
    eventBus.on('sdrSettings', listener);
    try {
      expect(sdrService.rememberRecentTune(162_400_000.4, 'nfm')).toEqual({ freqHz: 162_400_000, mode: 'nfm' });
    } finally {
      eventBus.off('sdrSettings', listener);
    }
    expect(seen).toEqual([[{ freqHz: 162_400_000, mode: 'nfm' }]]);
    const snap = sdrService.snapshotSettings().recentTunes;
    snap[0].freqHz = 1;
    snap.push({ freqHz: 2, mode: 'am' });
    expect(sdrService.recentTunes).toEqual([{ freqHz: 162_400_000, mode: 'nfm' }]);
  });

  it('no tune goes through it by itself: only the callers that mean a typed tune', async () => {
    expect(await sdrService.connect({ ...STICK_A })).toBe(true);
    await sdrService.tune(sdrService.activeVfoId, 145_600_000);
    expect(sdrService.recentTunes).toEqual([]);
  });
});

describe('recent tunes in storage', () => {
  it('writes the list under the settings key at once, and a fresh load reads it back', async () => {
    vi.useFakeTimers();
    try {
      sdrService.rememberRecentTune(7_074_000, 'usb');
      sdrService.rememberRecentTune(145_500_000, 'nfm');
      // Now, not after the profile's 500 ms debounce.
      expect(stored().recentTunes).toEqual([
        { freqHz: 145_500_000, mode: 'nfm' },
        { freqHz: 7_074_000, mode: 'usb' },
      ]);
    } finally {
      vi.useRealTimers();
    }
    const fresh = await freshLoad();
    expect(fresh.recentTunes).toEqual([
      { freqHz: 145_500_000, mode: 'nfm' },
      { freqHz: 7_074_000, mode: 'usb' },
    ]);
    expect(fresh.snapshotSettings().recentTunes).toEqual(fresh.recentTunes);
  });

  it('drops a damaged stored list item by item', async () => {
    const fresh = await freshLoad({
      sticks: {},
      recentTunes: [
        { freqHz: 145_500_000, mode: 'nfm' },
        null,
        'x',
        { freqHz: '7074000', mode: 'usb' },
        { freqHz: Number.MAX_VALUE, mode: 'usb' },
        { freqHz: 2_000_000_001, mode: 'usb' },
        { freqHz: 0, mode: 'usb' },
        { freqHz: -7_074_000, mode: 'usb' },
        { freqHz: 98_800_000, mode: 'bogus' },
        { freqHz: 98_800_000 },
        { freqHz: 7_074_000.4, mode: 'usb' },
        { freqHz: 145_500_000, mode: 'am' }, // a repeat: the first (newest) wins
        { freqHz: 121_500_000, mode: 'am' },
        { freqHz: 156_800_000, mode: 'nfm' },
        { freqHz: 433_920_000, mode: 'nfm' },
        // Above every driver's top (1766 MHz): damage.
        { freqHz: 2_000_000_000, mode: 'raw' },
        { freqHz: 1_766_000_000, mode: 'raw' },
        { freqHz: 14_070_000, mode: 'usb' }, // the seventh good one
      ],
    });
    expect(fresh.recentTunes).toEqual([
      { freqHz: 145_500_000, mode: 'nfm' },
      { freqHz: 7_074_000, mode: 'usb' },
      { freqHz: 121_500_000, mode: 'am' },
      { freqHz: 156_800_000, mode: 'nfm' },
      { freqHz: 433_920_000, mode: 'nfm' },
      { freqHz: 1_766_000_000, mode: 'raw' },
    ]);
    expect((await freshLoad({ sticks: {}, recentTunes: { 0: { freqHz: 1, mode: 'am' } } })).recentTunes).toEqual([]);
    expect((await freshLoad({ sticks: {} })).recentTunes).toEqual([]);
  });

  it("is global: another stick's profile keeps the list, and the list stays out of the profiles", async () => {
    expect(await sdrService.connect({ ...STICK_A })).toBe(true);
    sdrService.rememberRecentTune(145_500_000, 'nfm');
    await sdrService.disconnect();
    expect(await sdrService.connect({ ...STICK_B })).toBe(true);
    expect(sdrService.recentTunes).toEqual([{ freqHz: 145_500_000, mode: 'nfm' }]);
    sdrService.rememberRecentTune(7_074_000, 'usb');
    await sdrService.disconnect();
    expect(await sdrService.connect({ ...STICK_A })).toBe(true);
    expect(sdrService.recentTunes).toEqual([
      { freqHz: 7_074_000, mode: 'usb' },
      { freqHz: 145_500_000, mode: 'nfm' },
    ]);
    await sdrService.disconnect();
    const file = stored();
    expect(file.recentTunes).toHaveLength(2);
    for (const profile of Object.values(file.sticks)) expect(profile).not.toHaveProperty('recentTunes');
  });
});
