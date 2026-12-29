import { describe, expect, it } from 'vitest';
import config from '@/const/config';
import { DC_GUARD_BINS, DC_MASK_BINS, channelBins } from '@/sdr/scan/channelPower';
import { MAX_SCAN_CHANNELS, buildChannels, channelKey, planWindows, scanUsableFraction } from '@/sdr/scan/scanPlan';
import { DECIMATION_OPTIONS } from '@/sdr/tuning';

const RANGE = { source: 'range', fromHz: 144_000_000, toHz: 146_000_000, stepHz: 12_500, group: null, list: [] };
// Fits one window at 2.4 MS/s: 144.2–145.8 MHz is ±806.25 kHz around
// 145.00625 MHz, inside the usable ±900 kHz (0.75 of the rate;
// the full 2 m band, ±1.006 MHz, is not).
const ONE_WINDOW = { ...RANGE, fromHz: 144_200_000, toHz: 145_800_000 };
// Three 25 kHz channels spanHz end to end: the usable 1.8 MHz holds their
// passbands only from centres within (1.775 MHz − spanHz) / 2 of the middle one.
const triplet = (firstHz, spanHz) => buildChannels({
  ...RANGE, source: 'list', stepHz: 25_000,
  list: [firstHz, firstHz + spanHz / 2, firstHz + spanHz].map(freqHz => ({ freqHz, bandwidthHz: 25_000 })),
}, []).channels;

describe('scan plan', () => {
  it('builds every step of a range, inclusive, and refuses a bad or oversized one', () => {
    const { channels, error } = buildChannels(RANGE, []);
    expect(error).toBeNull();
    expect(channels).toHaveLength(161);
    expect([channels[0].freqHz, channels.at(-1).freqHz]).toEqual([144_000_000, 146_000_000]);
    expect(buildChannels({ ...RANGE, toHz: 170_000_000, stepHz: 1_000 }, [])).toMatchObject({ error: 'tooMany', count: 26_001 });
    expect(buildChannels({ ...RANGE, toHz: 143_000_000 }, []).error).toBe('invalid');
  });

  it('gives a range channel no mode or width of its own, and measures it across one step', () => {
    const [first] = buildChannels(RANGE, []).channels;
    expect(first).toEqual({
      key: '144000000', freqHz: 144_000_000, mode: null, bandwidthHz: null, label: null, bookmarkId: null, widthHz: 12_500,
    });
    expect(channelKey(144_000_000.4)).toBe('144000000');
    // A step the Scanner tab does not offer, a non-number or an unknown source is refused.
    expect(buildChannels({ ...RANGE, stepHz: 12_345 }, []).error).toBe('invalid');
    expect(buildChannels({ ...RANGE, fromHz: Number.NaN }, []).error).toBe('invalid');
    expect(buildChannels({ ...RANGE, source: 'network' }, []).error).toBe('invalid');
    expect(buildChannels(null, []).error).toBe('invalid');
  });

  it('takes only the bookmarks marked for scans, never a scene, with their mode and width', () => {
    const bookmarks = [
      { id: 'a', kind: 'frequency', freqHz: 145_500_000, mode: 'nfm', name: 'S20', group: 'Favourites', bandwidthHz: 12_500, includeInScan: true },
      { id: 'b', kind: 'frequency', freqHz: 118_100_000, mode: 'am', name: 'Tower', group: 'Airband', bandwidthHz: null, includeInScan: false },
      { id: 'c', kind: 'scene', freqHz: 119_000_000, mode: null, name: 'Airport', group: 'Airband', includeInScan: true },
    ];
    expect(buildChannels({ ...RANGE, source: 'bookmarks' }, bookmarks).channels).toEqual([
      expect.objectContaining({ freqHz: 145_500_000, mode: 'nfm', bandwidthHz: 12_500, label: 'S20', bookmarkId: 'a' }),
    ]);
    expect(buildChannels({ ...RANGE, source: 'bookmarks', group: 'Airband' }, bookmarks).error).toBe('empty');
  });

  it('measures a bookmark without a width across its mode default, sorted, one per frequency', () => {
    const bookmarks = [
      { id: 'x', freqHz: 118_700_000, mode: 'am', name: 'Approach', group: 'Airband', bandwidthHz: null, includeInScan: true },
      { id: 'y', freqHz: 118_100_000, mode: 'am', name: 'Tower', group: 'Airband', bandwidthHz: null, includeInScan: true },
      { id: 'z', freqHz: 118_100_000, mode: 'nfm', name: 'Tower again', group: 'Airband', bandwidthHz: null, includeInScan: true },
    ];
    const { channels } = buildChannels({ ...RANGE, source: 'bookmarks', group: 'Airband' }, bookmarks);
    expect(channels.map(c => [c.freqHz, c.bookmarkId, c.widthHz])).toEqual([
      [118_100_000, 'y', 8_000],
      [118_700_000, 'x', 8_000],
    ]);
  });

  it('takes a typed list, one entry per frequency', () => {
    const list = [{ freqHz: 162_400_000, bandwidthHz: 12_500 }, { freqHz: 156_800_000, bandwidthHz: null }, { freqHz: 162_400_000, bandwidthHz: null }];
    expect(buildChannels({ ...RANGE, source: 'list', list }, []).channels.map(c => c.freqHz)).toEqual([156_800_000, 162_400_000]);
    // An entry without a width is measured across the step.
    expect(buildChannels({ ...RANGE, source: 'list', list }, []).channels.map(c => c.widthHz)).toEqual([12_500, 12_500]);
    expect(buildChannels({ ...RANGE, source: 'list', list: [] }, []).error).toBe('empty');
    const long = Array.from({ length: MAX_SCAN_CHANNELS + 1 }, (_, k) => ({ freqHz: 100_000_000 + k * 1_000, bandwidthHz: null }));
    expect(buildChannels({ ...RANGE, source: 'list', list: long }, [])).toMatchObject({ error: 'tooMany', count: MAX_SCAN_CHANNELS + 1 });
  });

  it('keeps a plan that fits in one window at the current centre, else hops with no channel on DC', () => {
    const { channels } = buildChannels(ONE_WINDOW, []);
    expect(planWindows(channels, { rateHz: 2_400_000, captureCentreHz: 145_006_250 })).toEqual({
      ok: true, hops: false, recentre: false, windows: [{ centreHz: 145_006_250, from: 0, to: 129 }], fftSize: 2048,
    });
    // A channel on DC is not a fit: still one window, moved off it once.
    const offDc = planWindows(channels, { rateHz: 2_400_000, captureCentreHz: 145_000_000 });
    expect(offDc).toMatchObject({ ok: true, hops: false, recentre: true });
    expect(offDc.windows).toHaveLength(1);
    // 144.2–148 MHz: 3.81 MHz with the passbands, about 1.8 MHz a window.
    const wide = buildChannels({ ...ONE_WINDOW, toHz: 148_000_000 }, []).channels;
    const plan = planWindows(wide, { rateHz: 2_400_000, captureCentreHz: 145_000_000 });
    expect(plan).toMatchObject({ hops: true, recentre: true });
    expect(plan.windows).toHaveLength(3);
    let covered = 0;
    for (const w of plan.windows) {
      const offsets = wide.slice(w.from, w.to).map(c => Math.abs(c.freqHz - w.centreHz));
      expect(Math.max(...offsets)).toBeLessThanOrEqual((2_400_000 * 0.75) / 2);
      expect(Math.min(...offsets)).toBeGreaterThanOrEqual(2_000);
      covered += w.to - w.from;
    }
    expect(covered).toBe(wide.length);
  });

  it('puts the centre between two channels, and a lone channel off DC by its half width and the guard', () => {
    // Two bookmarks 1.5 MHz apart: one window, its centre halfway between them.
    const pair = [
      { key: '144800000', freqHz: 144_800_000, widthHz: 12_500 },
      { key: '146300000', freqHz: 146_300_000, widthHz: 12_500 },
    ];
    expect(planWindows(pair, { rateHz: 2_400_000, captureCentreHz: 100_000_000 })).toEqual({
      ok: true, hops: false, recentre: true, windows: [{ centreHz: 145_550_000, from: 0, to: 2 }], fftSize: 2048,
    });
    // Three far apart: three windows, each channel's half width plus the
    // DC guard off its centre. At 2.4 MS/s the 12.5 kHz channels take 2048
    // points (1172 Hz bins), so the guard is the DC mask's 3 bins and two
    // more, 5.86 kHz, not the 2 kHz floor.
    const far = [
      { key: '118100000', freqHz: 118_100_000, widthHz: 12_500 },
      { key: '145500000', freqHz: 145_500_000, widthHz: 12_500 },
      { key: '433500000', freqHz: 433_500_000, widthHz: 12_500 },
    ];
    const plan = planWindows(far, { rateHz: 2_400_000, captureCentreHz: 145_500_000 });
    expect(plan).toMatchObject({ hops: true, recentre: true });
    expect(plan.windows.map(w => [w.from, w.to])).toEqual([[0, 1], [1, 2], [2, 3]]);
    // The first window a half width and the guard below its channel; the
    // others on its bin grid, each the grid point nearest that
    // distance on one side or the other: within half a bin of it.
    const binHz = 2_400_000 / 2048;
    expect(plan.windows[0].centreHz - far[0].freqHz).toBe(-12_109.375);
    for (const w of plan.windows.slice(1)) {
      expect(Math.abs(Math.abs(w.centreHz - far[w.from].freqHz) - 12_109.375)).toBeLessThanOrEqual(binHz / 2);
      const bins = (w.centreHz - plan.windows[0].centreHz) / binHz;
      expect(Math.abs(bins - Math.round(bins)) * binHz).toBeLessThanOrEqual(0.5);
    }
    // A hopping plan whose first window happens to be the current capture does not recentre.
    expect(planWindows(far, { rateHz: 2_400_000, captureCentreHz: 118_087_890.625 }).recentre).toBe(false);
    expect(planWindows([], { rateHz: 2_400_000, captureCentreHz: 100_000_000 })).toEqual({ ok: true, hops: false, recentre: false, windows: [], fftSize: null });
  });

  it('measures a lone channel wider than the window from just off DC', () => {
    // A 250 kHz channel at 225 kS/s: the usable 191 kHz cannot hold it, so
    // the window sits a guard below it and measures what it can.
    const wide = [{ key: '98800000', freqHz: 98_800_000, widthHz: 250_000 }];
    expect(planWindows(wide, { rateHz: 225_000, captureCentreHz: 90_000_000 })).toEqual({
      ok: true, hops: false, recentre: true, windows: [{ centreHz: 98_798_000, from: 0, to: 1 }], fftSize: 1024,
    });
  });

  it('keeps every channel centre clear of the DC mask, in bins at the plan\'s FFT size', () => {
    const binHz = 2_400_000 / 2048;
    // Two bins past the mask: one more and a channel there reads ~1.2 dB low.
    expect(DC_GUARD_BINS).toBe(DC_MASK_BINS + 2);
    const guard = DC_GUARD_BINS * binHz;
    // A 2 m range with the capture kept 2.5 kHz above 145.000 MHz: a 2 kHz
    // guard accepted it, and the mask (±3.5 kHz) ate that channel.
    const { channels } = buildChannels(ONE_WINDOW, []);
    const kept = planWindows(channels, { rateHz: 2_400_000, captureCentreHz: 145_002_500 });
    expect(kept).toMatchObject({ ok: true, hops: false, recentre: true });
    const offsets = channels.map(c => Math.abs(c.freqHz - kept.windows[0].centreHz));
    expect(Math.min(...offsets)).toBeGreaterThanOrEqual(guard);
    // Two NFM bookmarks 6.25 kHz apart: their midpoint is 3.1 kHz from each,
    // inside the mask; the window goes beyond them instead.
    const pair = buildChannels({ ...RANGE, source: 'bookmarks' }, [
      { id: 'a', freqHz: 145_500_000, mode: 'nfm', name: 'A', bandwidthHz: null, includeInScan: true },
      { id: 'b', freqHz: 145_506_250, mode: 'nfm', name: 'B', bandwidthHz: null, includeInScan: true },
    ]).channels;
    const apart = planWindows(pair, { rateHz: 2_400_000, captureCentreHz: 145_503_125 });
    expect(apart).toMatchObject({ ok: true, hops: false, recentre: true });
    for (const c of pair) expect(Math.abs(c.freqHz - apart.windows[0].centreHz)).toBeGreaterThanOrEqual(guard);
    // At 240 kS/s (1024 points, 234 Hz bins) four bins are under 2 kHz: the floor stays.
    const narrow = buildChannels({ ...RANGE, fromHz: 99_925_000, toHz: 100_075_000, stepHz: 25_000 }, []).channels;
    expect(planWindows(narrow, { rateHz: 240_000, captureCentreHz: 100_002_000 })).toMatchObject({ ok: true, recentre: false });
  });

  it('doubles the FFT when finer bins save a window, and says which size it chose', () => {
    // Three 25 kHz channels 1.755 MHz end to end: centres within 10 kHz of
    // the middle one fit. 1024 points (2344 Hz bins) make the guard 11.7 kHz,
    // which rules them all out: two windows, the display would pause every
    // dwell. At 2048 points the guard is 5.86 kHz and one window holds them.
    const plan = planWindows(triplet(144_100_000, 1_755_000), { rateHz: 2_400_000, captureCentreHz: 145_000_000 });
    expect(plan).toMatchObject({ ok: true, hops: false, recentre: true, fftSize: 2048 });
    expect(plan.windows).toHaveLength(1);
    // Two such groups far apart: four windows at 1024 points, two at 2048.
    const two = [...triplet(144_100_000, 1_755_000), ...triplet(432_100_000, 1_755_000)];
    const fewer = planWindows(two, { rateHz: 2_400_000, captureCentreHz: 145_000_000 });
    expect(fewer).toMatchObject({ hops: true, fftSize: 2048 });
    expect(fewer.windows).toHaveLength(2);
    // 144.0–145.8 MHz at 25 kHz needs two windows at any size: the smaller FFT stays.
    const same = buildChannels({ ...RANGE, toHz: 145_800_000, stepHz: 25_000 }, []).channels;
    const kept = planWindows(same, { rateHz: 2_400_000, captureCentreHz: 145_000_000 });
    expect(kept).toMatchObject({ hops: true, fftSize: 1024 });
    expect(kept.windows).toHaveLength(2);
    // Every size up to the cap is tried, not only until one saves nothing:
    // 1.767 MHz end to end leaves centres within 4 kHz of the middle; 2048
    // points (5.86 kHz guard) save nothing over 1024, 4096 (2.93 kHz) do.
    const tight = planWindows(triplet(144_100_000, 1_767_000), { rateHz: 2_400_000, captureCentreHz: 145_000_000 });
    expect(tight).toMatchObject({ ok: true, hops: false, fftSize: 4096 });
    expect(tight.windows).toHaveLength(1);
    // Never past the cap: 1 kHz steps stay at 8192.
    const khz = buildChannels({ ...RANGE, toHz: 145_500_000, stepHz: 1_000 }, []).channels;
    expect(planWindows(khz, { rateHz: 2_400_000, captureCentreHz: 144_000_000 })).toMatchObject({ hops: true, fftSize: 8192 });
  });

  it('refuses a channel narrower than two bins of the scanner FFT, suggesting an offered rate where it fits', () => {
    const { channels } = buildChannels({ ...RANGE, toHz: 144_100_000, stepHz: 100 }, []);
    expect(channels).toHaveLength(1001);
    // Every effective rate the stick offers: each sample rate over each decimation.
    const offered = config.sdr.sampleRates.flatMap(rate => DECIMATION_OPTIONS.map(d => rate / d));
    // 8192 bins at 2.4 MS/s are 293 Hz: 100 Hz is a third of one. 8192
    // points fit a 50 ms frame from 163.84 kS/s, and 100 Hz spans two of
    // their bins up to 409.6 kS/s: 3.2 MS/s ÷ 8 = 400 k is the highest
    // offered rate in that range.
    expect(planWindows(channels, { rateHz: 2_400_000, captureCentreHz: 144_050_050, candidateRates: offered })).toEqual({
      ok: false, reason: 'stepTooFine', suggestRate: 400_000, hops: false, recentre: false, windows: [], fftSize: null,
    });
    // Without the rates above the stable limit (3.2 MS/s ÷ 8 goes): 1.536 MS/s ÷ 4.
    const stable = config.sdr.sampleRates.filter(rate => rate <= config.sdr.unstableAbove).flatMap(rate => DECIMATION_OPTIONS.map(d => rate / d));
    expect(planWindows(channels, { rateHz: 2_400_000, captureCentreHz: 144_050_050, candidateRates: stable }).suggestRate).toBe(384_000);
    // The same size rule as the engine's: 300 k plans with 8192 points
    // every 50 ms (not 4096 every 25 ms), and so does 250 k.
    for (const rate of [400_000, 384_000, 360_000, 300_000, 256_000, 250_000]) {
      expect(planWindows(channels, { rateHz: rate, captureCentreHz: 144_050_050 }), String(rate)).toMatchObject({ ok: true, fftSize: 8192 });
    }
    // Too wide a bin above 409.6 k; below 163.84 k only 2048 points fit a frame.
    for (const rate of [450_000, 480_000, 160_000, 150_000]) {
      expect(planWindows(channels, { rateHz: rate, captureCentreHz: 144_050_050 }), String(rate)).toMatchObject({ ok: false });
    }
    // Nothing offered fits: no suggestion, so the tab asks for a wider step.
    expect(planWindows(channels, { rateHz: 480_000, captureCentreHz: 144_050_050, candidateRates: [600_000, 480_000, 150_000] }).suggestRate).toBeNull();
    expect(planWindows(channels, { rateHz: 480_000, captureCentreHz: 144_050_050 }).suggestRate).toBeNull();
    // A 500 Hz CW bookmark: fine at 2.048 MS/s, not at 2.4.
    const cw = buildChannels({ ...RANGE, source: 'bookmarks' }, [
      { id: 'cw', freqHz: 7_030_000, mode: 'cw', name: 'CW', bandwidthHz: null, includeInScan: true },
    ]).channels;
    expect(cw[0].widthHz).toBe(500);
    expect(planWindows(cw, { rateHz: 2_400_000, captureCentreHz: 7_000_000, candidateRates: offered }))
      .toMatchObject({ ok: false, reason: 'stepTooFine', suggestRate: 2_048_000 });
    expect(planWindows(cw, { rateHz: 2_048_000, captureCentreHz: 7_000_000 })).toMatchObject({ ok: true, hops: false });
    // 1 kHz steps still fit at 2.4 MS/s (3.4 bins).
    const khz = buildChannels({ ...RANGE, toHz: 145_000_000, stepHz: 1_000 }, []).channels;
    expect(planWindows(khz, { rateHz: 2_400_000, captureCentreHz: 144_500_000 })).toMatchObject({ ok: true });
  });
});

// The usable share of the capture, measured on the real
// stick (R820T), 2026-10-16:
// at 2.4 MS/s a carrier at ±1.02 MHz (0.85) read 2.3–3.3 dB low and the
// −1 dB points sat at ±0.88–0.93 MHz (0.73–0.78), at 2.048 MS/s ±0.80 MHz
// (0.78); at 3.2 MS/s the default IF filter is −4 dB at ±1.2 MHz.
describe('scan plan: the usable share follows the rate (measured on the real stick)', () => {
  it('should keep 0.75 of the rate up to 2.4 MS/s and 0.65 at 3.2 MS/s, linear between', () => {
    for (const rate of [250_000, 1_024_000, 2_048_000, 2_400_000]) expect(scanUsableFraction(rate), String(rate)).toBe(0.75);
    expect(scanUsableFraction(3_200_000)).toBeCloseTo(0.65, 10);
    expect(scanUsableFraction(2_800_000)).toBeCloseTo(0.70, 10);
    expect(scanUsableFraction(2_560_000)).toBeCloseTo(0.73, 10);
    expect(scanUsableFraction(2_880_000)).toBeCloseTo(0.69, 10);
    // Past the highest measured rate it never grows back.
    expect(scanUsableFraction(4_000_000)).toBeCloseTo(0.65, 10);
  });

  it('should lay windows inside the measured share by default', () => {
    // 2 m at 12.5 kHz spans 2.0125 MHz: more than 0.75 × 2.4 MS/s (1.8 MHz),
    // so it hops at 2.4 MS/s; 0.65 × 3.2 MS/s (2.08 MHz) holds it in one window.
    const { channels } = buildChannels(RANGE, []);
    const at24 = planWindows(channels, { rateHz: 2_400_000, captureCentreHz: 145_006_250 });
    expect(at24).toMatchObject({ ok: true, hops: true });
    expect(at24.windows).toHaveLength(2);
    for (const w of at24.windows) {
      for (const c of channels.slice(w.from, w.to)) {
        expect(Math.abs(c.freqHz - w.centreHz) + c.widthHz / 2).toBeLessThanOrEqual((2_400_000 * 0.75) / 2 + 1e-6);
      }
    }
    const at32 = planWindows(channels, { rateHz: 3_200_000, captureCentreHz: 145_006_250 });
    expect(at32).toMatchObject({ ok: true, hops: false, recentre: false });
    // An explicit share still wins (the planner's own tests use it).
    expect(planWindows(channels, { rateHz: 2_400_000, captureCentreHz: 145_006_250, usableFraction: 0.85 }))
      .toMatchObject({ ok: true, hops: false });
  });

  it('should lay every hop window on the first window\'s bin grid', () => {
    // Two captures that give a channel different bins read different levels
    // for it: a carrier just short of a boundary pair's midpoint read 3–6 dB
    // louder in the other window's channel in both windows, and neither
    // opened it. On one grid both read the same bins.
    for (const [rate, step, toHz] of [[1_800_000, 1_000, 145_999_000], [2_400_000, 12_500, 150_000_000], [2_048_000, 25_000, 152_000_000]]) {
      const { channels } = buildChannels({ ...RANGE, toHz, stepHz: step }, []);
      const plan = planWindows(channels, { rateHz: rate, captureCentreHz: 120_000_000 });
      expect(plan, String(rate)).toMatchObject({ ok: true, hops: true });
      const binHz = rate / plan.fftSize;
      for (const w of plan.windows) {
        // On the grid to the whole Hz the stick is tuned in.
        const bins = (w.centreHz - plan.windows[0].centreHz) / binHz;
        expect(Math.abs(bins - Math.round(bins)) * binHz, `${rate} ${w.centreHz}`).toBeLessThanOrEqual(0.5);
        if (w !== plan.windows[0]) expect(Number.isInteger(w.centreHz)).toBe(true);
        // Still a fit: every channel inside the share, none on the guard.
        for (const c of channels.slice(w.from, w.to)) {
          const off = Math.abs(c.freqHz - w.centreHz);
          expect(off + c.widthHz / 2).toBeLessThanOrEqual((rate * scanUsableFraction(rate)) / 2 + 1e-6);
          expect(off).toBeGreaterThanOrEqual(2_000);
        }
      }
      expect(plan.windows.reduce((n, w) => n + w.to - w.from, 0)).toBe(channels.length);
    }
  });
});

describe('channelBins: one channel, the same bins in every window of a grid', () => {
  it('should give a channel whose edge sits on a bin centre the same bins after a sub-Hz tuning round-off', () => {
    // 1 kHz channels at 1.8 MS/s, 8192 points (219.7 Hz bins). The first
    // window's centre puts the 144.6725 MHz edge exactly on a bin centre
    // (675 kHz = 3072 bins); the second sits 3063 bins higher (the window the planner laid there), rounded to
    // the whole Hz the stick is tuned in (0.46 Hz off the grid).
    const rate = 1_800_000;
    const fftSize = 8192;
    const binHz = rate / fftSize;
    const pair = [
      { freqHz: 144_672_000, widthHz: 1_000 },
      { freqHz: 144_673_000, widthHz: 1_000 },
    ];
    const first = 143_997_500;
    const second = Math.round(first + 3063 * binHz);
    expect(second - (first + 3063 * binHz)).toBeCloseTo(-0.46, 2);
    const at = centreHz => Array.from(channelBins(pair, 0, 2, { fftSize, rateHz: rate, centreHz, defaultBwHz: 12_500 }))
      // As absolute bins of the first window's grid.
      .map(b => b + Math.round((centreHz - first) / binHz));
    expect(at(second)).toEqual(at(first));
  });
});

describe('scan plan: a fixed centre, one window or none (a recording)', () => {
  const range = (fromHz, toHz, stepHz) => buildChannels({ source: 'range', fromHz, toHz, stepHz }, []).channels;
  const RATE = 1_024_000;
  const CENTRE = 145_000_000;

  it('a range inside the usable band is one window at the fixed centre, no hop, no recentre', () => {
    const channels = range(144_800_000, 145_200_000, 12_500);
    const plan = planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE, fixedCentreHz: CENTRE });
    expect(plan.ok).toBe(true);
    expect(plan.hops).toBe(false);
    expect(plan.recentre).toBe(false);
    expect(plan.windows).toEqual([{ centreHz: CENTRE, from: 0, to: channels.length }]);
  });

  it('the fixed centre wins over the capture centre it is given', () => {
    const channels = range(144_900_000, 145_100_000, 25_000);
    const plan = planWindows(channels, { rateHz: RATE, captureCentreHz: 146_000_000, fixedCentreHz: CENTRE });
    expect(plan.ok).toBe(true);
    expect(plan.windows).toEqual([{ centreHz: CENTRE, from: 0, to: channels.length }]);
  });

  it('a range wider than the usable band is refused as outsideRecording (it would hop)', () => {
    const channels = range(144_000_000, 146_000_000, 12_500);
    const free = planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE });
    expect(free.hops).toBe(true);
    expect(planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE, fixedCentreHz: CENTRE }))
      .toMatchObject({ ok: false, reason: 'outsideRecording', hops: false, recentre: false, windows: [], fftSize: null });
  });

  it('a range beside the file is refused, a step too fine still says stepTooFine first', () => {
    expect(planWindows(range(150_000_000, 150_200_000, 25_000), { rateHz: RATE, captureCentreHz: CENTRE, fixedCentreHz: CENTRE }))
      .toMatchObject({ ok: false, reason: 'outsideRecording' });
    expect(planWindows(range(144_999_000, 145_001_000, 100), { rateHz: RATE, captureCentreHz: CENTRE, fixedCentreHz: CENTRE }))
      .toMatchObject({ ok: false, reason: 'stepTooFine' });
  });

  it('without a fixed centre nothing changes (the stick plans as before)', () => {
    const channels = range(144_000_000, 146_000_000, 12_500);
    expect(planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE, fixedCentreHz: undefined }))
      .toEqual(planWindows(channels, { rateHz: RATE, captureCentreHz: CENTRE }));
  });
});
