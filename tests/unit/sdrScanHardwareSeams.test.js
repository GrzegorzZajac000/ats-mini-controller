// App code (not a port). The scanner's hardware verdicts that land in the
// service:
// - the scan VFO's own bandwidth goes to the engine, at Start and whenever
//   its width or mode changes, so a range scan stops listing a WFM
//   station's sidebands as hits of their own;
// - a Resume does not hop when the capture already sits on the paused
//   window (the window's centre may be fractional; the capture's is whole);
// - a fresh profile's scan range is 144.500–146.000 MHz: with the measured
//   0.75 usable share the full 144–146 MHz hops at every rate but 3.2 MS/s,
//   which pauses the display; this one is a single window at 2.4 MS/s.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { buildChannels, planWindows } from '@/sdr/scan/scanPlan.js';

const STICK = Object.freeze({ vendorId: 0x0bda, productId: 0x2838, serialNumber: 'SCANHW' });
const KEY = '3034:10296:SCANHW';

const FIELDS = ['status', 'radio', 'settings', 'captureCenterHz', 'scanRun', 'scanEngine', 'activeVfoId', 'profileKey', 'lastProfileKey'];
const saved = {};
beforeEach(() => {
  for (const field of FIELDS) saved[field] = sdrService[field];
  saved.vfos = JSON.stringify(sdrService.vfos);
});
afterEach(() => {
  for (const field of FIELDS) sdrService[field] = saved[field];
  sdrService.vfos = JSON.parse(saved.vfos);
  delete sdrService.profiles.sticks[KEY];
  vi.restoreAllMocks();
});

describe('the scan VFO\'s bandwidth reaches the engine', () => {
  // A running stick the plan fits around without a hop (the scan form's own
  // 2 m range at 2.4 MS/s, the capture already inside it).
  function running() {
    sdrService.loadProfile({ ...STICK });
    Object.assign(sdrService, {
      status: SDR_STATUS.RUNNING,
      radio: { getSampleRate: () => 2_400_000, isBiasTeeEnabled: () => false },
      captureCenterHz: 145_250_000,
    });
    sdrService.settings = { ...sdrService.settings, sampleRate: 2_400_000, decimation: 1, scanner: { ...sdrService.settings.scanner, source: 'range', fromHz: 144_500_000, toHz: 146_000_000, stepHz: 12_500 } };
    vi.spyOn(sdrService, 'hardwareReady').mockReturnValue(true);
    vi.spyOn(sdrService, 'recenter').mockResolvedValue();
  }

  it('at Start: the scan VFO\'s width, beside the meter widths', async () => {
    running();
    sdrService.setVfoMode(sdrService.activeVfoId, 'nfm', 12_500);
    const start = vi.spyOn(sdrService.scanEngine, 'start');
    expect(await sdrService.startScan()).toEqual({ ok: true });
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0][1]).toMatchObject({ bandwidthHz: 12_500 });
    await sdrService.stopScan();
  });

  it('a width or mode change of the scan VFO while it scans goes to the engine too', async () => {
    running();
    sdrService.setVfoMode(sdrService.activeVfoId, 'nfm', 12_500);
    expect(await sdrService.startScan()).toEqual({ ok: true });
    const setOptions = vi.spyOn(sdrService.scanEngine, 'setOptions');
    sdrService.setVfoBandwidth(sdrService.activeVfoId, 25_000);
    expect(setOptions).toHaveBeenCalledWith(expect.objectContaining({ bandwidthHz: 25_000 }));
    setOptions.mockClear();
    sdrService.setVfoMode(sdrService.activeVfoId, 'wfm', 200_000);
    expect(setOptions).toHaveBeenCalledWith(expect.objectContaining({ bandwidthHz: 200_000 }));
    await sdrService.stopScan();
  });
});

describe('Resume after a sweep pause', () => {
  it('does not hop when the capture already sits on the paused window (a fractional window centre)', async () => {
    const resume = vi.fn();
    sdrService.scanEngine = {
      state: 'paused',
      windowIndex: 0,
      plan: { windows: [{ centreHz: 145_250_000.4 }] },
      resume,
    };
    const run = { resuming: true };
    sdrService.scanRun = run;
    sdrService.captureCenterHz = 145_250_000;
    const hop = vi.spyOn(sdrService, 'scanHop').mockResolvedValue();
    await sdrService.resumeAway(run, Promise.resolve());
    expect(hop).not.toHaveBeenCalled();
    expect(resume).toHaveBeenCalledTimes(1);
  });

  it('hops when the capture is elsewhere', async () => {
    const resume = vi.fn();
    sdrService.scanEngine = { state: 'paused', windowIndex: 0, plan: { windows: [{ centreHz: 145_250_000.4 }] }, resume };
    const run = { resuming: true };
    sdrService.scanRun = run;
    sdrService.captureCenterHz = 144_000_000;
    const hop = vi.spyOn(sdrService, 'scanHop').mockResolvedValue();
    await sdrService.resumeAway(run, Promise.resolve());
    expect(hop).toHaveBeenCalledWith(145_250_000.4);
    expect(resume).toHaveBeenCalledTimes(1);
  });
});

describe('the default scan range', () => {
  // 144.700–146.000 MHz (APRS 144.800 kept) so it is one window at
  // the 1.8 MS/s default rate too, not only at 2.4 MS/s.
  it('a fresh profile scans 144.700–146.000 MHz at 12.5 kHz: one window at 1.8 and at 2.4 MS/s, the display never paused', () => {
    sdrService.loadProfile({ ...STICK });
    const { scanner } = sdrService.settings;
    expect(scanner).toMatchObject({ source: 'range', fromHz: 144_700_000, toHz: 146_000_000, stepHz: 12_500 });
    const { channels } = buildChannels(scanner, []);
    expect(channels).toHaveLength(105);
    for (const rateHz of [1_800_000, 2_400_000]) {
      const plan = planWindows(channels, { rateHz, captureCentreHz: 145_350_000 });
      expect(plan.ok, `${rateHz}`).toBe(true);
      expect(plan.windows, `${rateHz}`).toHaveLength(1);
      expect(plan.hops, `${rateHz}`).toBe(false);
    }
    // The old default (144.500–146.000) hops at 1.8 MS/s: why it moved.
    const old = buildChannels({ ...scanner, fromHz: 144_500_000 }, []).channels;
    expect(planWindows(old, { rateHz: 1_800_000, captureCentreHz: 145_250_000 }).windows.length).toBeGreaterThan(1);
  });

  it('a stored range is kept as it was (144–146 MHz from before the default changed)', () => {
    sdrService.profiles.sticks[KEY] = { scanner: { source: 'range', fromHz: 144_000_000, toHz: 146_000_000, stepHz: 12_500 } };
    sdrService.loadProfile({ ...STICK });
    expect(sdrService.settings.scanner).toMatchObject({ fromHz: 144_000_000, toHz: 146_000_000 });
  });
});
