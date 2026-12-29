import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// 1.8 MS/s is the default sample rate. The expected numbers
// below (centres, FFT geometry, call logs) are written around 2.4 MS/s, so
// these cases keep that rate as THEIR default; the default itself is pinned
// in sdrRtlsdrSettings.test.js and sdrConnectSampleRate.test.js.
vi.mock('@/sdr/sources/rtlsdr/rtlsdrCapabilities.js', async importOriginal => ({
  ...(await importOriginal()),
  RTLSDR_DEFAULT_SAMPLE_RATE: 2_400_000,
}));


// Found with the fake stick: a capture that FOLLOWS a VFO puts
// it a quarter of the effective rate off DC, toward the side the capture
// came from, so it sits well inside the capture and away from the DC
// remover's notch (it used to land exactly on DC). 'centre' tuning keeps
// the VFO on the centre (the user chose it) and a scene keeps its stored
// centre. The engine's Radio is faked as in sdrSessionSeams.test.js.
vi.mock('@/sdr/radio/radio.js', () => import('./helpers/fakeSdrRadio.js'));
vi.mock('@/sdr/device/rtl2832u.js', () => ({
  RTL2832U: { requestDevice: async () => { throw Object.assign(new Error('none'), { type: 'NoDeviceSelected' }); } },
}));

const { radios } = await import('./helpers/fakeSdrRadio.js');
const { default: sdrService } = await import('@/sdr/SdrService');

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'FOLLOW', productName: 'Blog V4', manufacturerName: 'RTLSDRBlog' });
const FIRST = {
  vfos: JSON.stringify(sdrService.vfos),
  activeVfoId: sdrService.activeVfoId,
  bookmarks: JSON.stringify(sdrService.bookmarks),
};

beforeEach(() => {
  radios.length = 0;
  Object.defineProperty(navigator, 'usb', { value: {}, configurable: true });
  vi.spyOn(sdrService, 'ensureAudio').mockResolvedValue();
});
afterEach(async () => {
  await sdrService.disconnect();
  sdrService.profiles.sticks = {};
  sdrService.recordingEngine.disarmSchedule();
  sdrService.vfos = JSON.parse(FIRST.vfos);
  sdrService.activeVfoId = FIRST.activeVfoId;
  sdrService.bookmarks = JSON.parse(FIRST.bookmarks);
  sdrService.persistBookmarks();
  delete navigator.usb;
  vi.restoreAllMocks();
});

// Where VFO `id` sits in the capture, as a share of the effective rate.
const offDc = id => {
  const vfo = sdrService.vfos.find(v => v.id === id);
  return (vfo.freqHz - sdrService.captureCenterHz) / sdrService.effectiveRate();
};

// Connect follows the active VFO too (m10): VFO A at 145.5 MHz, the
// capture a quarter of 2.4 MS/s below it.
async function connect() {
  expect(await sdrService.connect({ ...STICK })).toBe(true);
  expect(sdrService.captureCenterHz).toBe(145_500_000 - 600_000);
}

describe('a recentre that follows a VFO puts it off DC', () => {
  it('connect (m10): the active VFO a quarter of the effective rate off DC, decimation included, and no "moved" toast', async () => {
    const moved = vi.fn();
    const { default: eventBus } = await import('@/class/EventBus');
    eventBus.on('sdrHfRecentred', moved);
    try {
      await connect();
      expect(offDc('A')).toBeCloseTo(0.25, 6);
      await sdrService.disconnect();
      sdrService.profiles.sticks['3034:10296:FOLLOW'] = { ...sdrService.profiles.sticks['3034:10296:FOLLOW'], decimation: 4 };
      expect(await sdrService.connect({ ...STICK })).toBe(true);
      expect(sdrService.effectiveRate()).toBe(600_000);
      expect(sdrService.captureCenterHz).toBe(145_500_000 - 150_000);
      expect(Math.abs(offDc('A'))).toBeGreaterThanOrEqual(0.01);
    } finally {
      eventBus.off('sdrHfRecentred', moved);
    }
    expect(moved).not.toHaveBeenCalled();
  });

  it('sticky tuning past 90 %: a quarter of the rate off DC, on the side the capture came from', async () => {
    await connect();
    await sdrService.tune('A', 100_000_000); // down: the capture came from above
    expect(sdrService.captureCenterHz).toBe(100_000_000 + 600_000);
    expect(offDc('A')).toBeCloseTo(-0.25, 6);
    await sdrService.tune('A', 145_500_000); // up: from below
    expect(sdrService.captureCenterHz).toBe(145_500_000 - 600_000);
    expect(offDc('A')).toBeCloseTo(0.25, 6);
    // Tuning on inside the capture is an NCO move: the centre stays.
    await sdrService.tune('A', 145_200_000);
    expect(sdrService.captureCenterHz).toBe(144_900_000);
  });

  it('follows the effective rate (decimation): a quarter of what the channels see', async () => {
    await connect();
    await sdrService.setDecimation(4); // 600 kS/s
    await sdrService.tune('A', 146_000_000);
    expect(sdrService.captureCenterHz).toBe(146_000_000 - 150_000);
    expect(Math.abs(offDc('A'))).toBeGreaterThan(0.01);
  });

  it("'centre' tuning keeps the VFO on the centre: the user chose that", async () => {
    await connect();
    sdrService.setVfoTuningMode('A', 'centre');
    await sdrService.tune('A', 145_600_000);
    expect(sdrService.captureCenterHz).toBe(145_600_000);
  });

  it('"Re-centre here" and the recapture dialog (activateVfoWithRecenter, requestVfo)', async () => {
    await connect();
    sdrService.addVfo(150_000_000, 'nfm'); // B, outside
    sdrService.setActiveVfo('A');
    expect(await sdrService.activateVfoWithRecenter('B')).toBe(true);
    expect(sdrService.captureCenterHz).toBe(150_000_000 - 600_000);
    expect(Math.abs(offDc('B'))).toBeGreaterThan(0.01);
    // requestVfo's silent path ("always re-centre"; B would be left behind).
    sdrService.setAutoRecentre(true);
    sdrService.requestVfo('A');
    await vi.waitFor(() => expect(sdrService.activeVfoId).toBe('A'));
    expect(sdrService.captureCenterHz).toBe(145_500_000 + 600_000);
    expect(Math.abs(offDc('A'))).toBeGreaterThan(0.01);
  });

  it('a scheduled recording that has to move the capture (a free-tuning VFO)', async () => {
    await connect();
    sdrService.setVfoTuningMode('A', 'free');
    vi.spyOn(sdrService, 'startRecording').mockResolvedValue({ ok: true });
    await sdrService.fireScheduleEntry({ id: 'sch', startUtc: new Date().toISOString(), minutes: 15, freqHz: 156_800_000, mode: 'nfm' });
    expect(sdrService.getActiveVfo().freqHz).toBe(156_800_000);
    expect(sdrService.captureCenterHz).toBe(156_800_000 - 600_000);
  });

  it('a bookmark (and so a Signals or Stations row: they tune the same way)', async () => {
    await connect();
    const bm = sdrService.addBookmark({ freqHz: 118_300_000, name: 'Tower', mode: 'am' });
    expect(await sdrService.applyBookmark(bm.id)).toBe(true);
    expect(sdrService.captureCenterHz).toBe(118_300_000 + 600_000);
    expect(Math.abs(offDc('A'))).toBeGreaterThan(0.01);
  });

  it('no follow ever leaves the VFO within 1 % of the rate of DC, from either side and at every rate', async () => {
    await connect();
    for (const rate of [2_400_000, 1_024_000, 250_000]) {
      await sdrService.setSampleRate(rate);
      for (const hz of [100_000_000, 433_000_000, 145_000_000, 88_000_000]) {
        await sdrService.tune('A', hz);
        expect(Math.abs(offDc('A')), `${hz} at ${rate}`).toBeGreaterThanOrEqual(0.01);
      }
    }
  });

  it('a scene keeps the centre it stored, even one with a VFO on it', async () => {
    await connect();
    sdrService.setVfoTuningMode('A', 'centre');
    await sdrService.tune('A', 145_700_000);
    const scene = sdrService.addBookmark({ kind: 'scene', name: 'On DC' });
    expect(scene.scene.centerHz).toBe(145_700_000);
    sdrService.setVfoTuningMode('A', 'sticky');
    await sdrService.tune('A', 100_000_000);
    expect(await sdrService.applyScene(scene.id)).toEqual({ ok: true });
    expect(sdrService.captureCenterHz).toBe(145_700_000);
  });
});

describe('connect publishes the stick’s own VFOs', () => {
  it('a stored profile with three VFOs: the first sdrVfos after connect carries all three', async () => {
    const { default: eventBus } = await import('@/class/EventBus');
    const stored = [
      { freqHz: 145_500_000, mode: 'nfm' },
      { freqHz: 145_600_000, mode: 'nfm' },
      { freqHz: 118_300_000, mode: 'am' },
    ];
    sdrService.profiles.sticks['3034:10296:FOLLOW'] = { vfos: stored, activeVfoId: 'B' };
    const published = [];
    const onVfos = next => published.push(next);
    eventBus.on('sdrVfos', onVfos);
    try {
      expect(await sdrService.connect({ ...STICK })).toBe(true);
    } finally {
      eventBus.off('sdrVfos', onVfos);
    }
    expect(published.length).toBeGreaterThan(0);
    expect(published[0].vfos.map(v => [v.id, v.freqHz])).toEqual([['A', 145_500_000], ['B', 145_600_000], ['C', 118_300_000]]);
    expect(published[0].activeVfoId).toBe('B');
  });
});
