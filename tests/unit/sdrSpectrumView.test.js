import { afterEach, describe, expect, it } from 'vitest';
import sdrService from '@/sdr/SdrService';
import {
  binToFreq,
  channelPowerDb,
  dbTicks,
  estimateNoiseFloor,
  dbToY,
  findSignals,
  freqTicks,
  freqToBin,
  freqToX,
  measureCarrierPeak,
  niceStep,
  mergePeaks,
  occupiedWidthHz,
  timeTicks,
} from '@/sdr/spectrumView';

describe('spectrumView mapping', () => {
  it('maps bins, frequencies and pixels both ways', () => {
    expect(binToFreq(4096, 8192, 2400000, 145500000)).toBe(145500000);
    expect(binToFreq(0, 8192, 2400000, 145500000)).toBe(145500000 - 1200000);
    expect(freqToBin(145500000, 8192, 2400000, 145500000)).toBe(4096);
    expect(freqToX(145500000, 145200000, 145800000, 664)).toBeCloseTo(332, 6);
    expect(freqToX(145200000, 145200000, 145800000, 664)).toBe(0);
    expect(dbToY(-40, -40, -112, 200)).toBe(0);
    expect(dbToY(-112, -40, -112, 200)).toBe(200);
    expect(dbToY(-76, -40, -112, 200)).toBe(100);
  });

  it('ticks nicely (a 600 kHz view: 50 kHz steps)', () => {
    expect(niceStep(30000)).toBe(50000);
    expect(niceStep(50000)).toBe(50000);
    const { ticks, step } = freqTicks(145200000, 145800000, 664);
    expect(step).toBe(50000);
    expect(ticks[0]).toBe(145200000);
    expect(ticks.at(-1)).toBe(145750000);
    const dbs = dbTicks(-40, -112, 200, 36);
    expect(dbs.ticks).toContain(-100);
    expect(dbs.ticks).toContain(-40);
    const { ticks: tt } = timeTicks(25, 296, 96);
    expect(tt[0]).toEqual({ y: 0, seconds: 0 });
    expect(tt[1].seconds).toBe(5);
  });
});

describe('findSignals + channelPowerDb', () => {
  it('finds local maxima above the floor and thins crowds', () => {
    const db = new Float32Array(100).fill(-100);
    db[20] = -60;
    db[21] = -62;
    db[50] = -70;
    db[80] = -99;
    const found = findSignals(db, { floorDb: -100 });
    expect(found.map(p => p.bin)).toEqual([20, 50]);
    // Crowded: the stronger neighbor wins.
    db[24] = -65;
    expect(findSignals(db, { floorDb: -100 }).map(p => p.bin)).toEqual([20, 50]);
    // Flat: no maxima (strictly-greater right edge refuses plateaus).
    expect(findSignals(new Float32Array(100).fill(-50), { floorDb: -100 })).toEqual([]);
  });

  it('integrates a channel to its total power', () => {
    // Two equal bins: +3 dB over one.
    const db = new Float32Array([-100, -60, -60, -100]);
    expect(channelPowerDb(db, 1, 2)).toBeCloseTo(-57, 1);
    expect(channelPowerDb(db, 0, 0)).toBeCloseTo(-100, 1);
  });
});

describe('sdrService markers', () => {
  const savedMarkers = sdrService.markers.map(m => ({ ...m }));
  const savedArmed = sdrService.armed;
  const savedShow = sdrService.settings.showMarkers;
  afterEach(() => {
    sdrService.markers = savedMarkers.map(m => ({ ...m }));
    sdrService.armed = savedArmed;
    sdrService.settings.showMarkers = savedShow;
  });

  it('arms, places and removes markers, rejecting garbage', () => {
    expect(sdrService.addMarker({ type: 'bogus', freqHz: 100 })).toBe(null);
    expect(sdrService.addMarker({ type: 'marker', freqHz: -5 })).toBe(null);
    sdrService.setArmed('bogus');
    expect(sdrService.armed).toBe(savedArmed);
    sdrService.setArmed('marker');
    expect(sdrService.armed).toBe('marker');
    const marker = sdrService.addMarker({ type: 'marker', freqHz: 145500000 });
    expect(marker).not.toBe(null);
    expect(sdrService.armed).toBe(null);
    expect(sdrService.settings.showMarkers).toBe(true);
    const probe = sdrService.addMarker({ type: 'power', freqHz: 145500000, bwHz: 12500 });
    expect(probe.bwHz).toBe(12500);
    expect(sdrService.removeMarker('missing')).toBe(false);
    expect(sdrService.removeMarker(marker.id)).toBe(true);
    expect(sdrService.markers).toHaveLength(savedMarkers.length + 1);
  });
});

describe('measureCarrierPeak', () => {
  // 2.4 MS/s, 8192 bins: 293 Hz RBW, the calibration peak 84 Hz above the
  // reference (a fractional-bin case the interpolation must resolve).
  const fftSize = 8192;
  const sampleRate = 2400000;
  const centerHz = 169650000;
  const refHz = 169650000;

  function frameWith(peakHz) {
    const db = new Float32Array(fftSize).fill(-110);
    const cBin = ((peakHz - centerHz) * fftSize) / sampleRate + fftSize / 2;
    for (let b = Math.floor(cBin) - 8; b <= Math.ceil(cBin) + 8; b++) {
      if (b < 0 || b >= fftSize) continue;
      db[b] = -110 + 60 * Math.exp(-(((b - cBin) / 1.5) ** 2));
    }
    return db;
  }

  it('interpolates a fractional-bin peak to ~1/10 bin', () => {
    const peak = measureCarrierPeak(frameWith(refHz + 84), fftSize, sampleRate, centerHz, refHz);
    expect(Math.abs(peak - (refHz + 84))).toBeLessThan(30);
  });

  it('returns null when the reference is outside the frame', () => {
    const db = new Float32Array(fftSize).fill(-110);
    expect(measureCarrierPeak(db, fftSize, sampleRate, centerHz, centerHz + sampleRate)).toBeNull();
  });

  it('ignores a stronger carrier outside the search window', () => {
    const db = frameWith(refHz + 84);
    const farBin = Math.round(freqToBin(refHz + 100000, fftSize, sampleRate, centerHz));
    db[farBin] = -20;
    const peak = measureCarrierPeak(db, fftSize, sampleRate, centerHz, refHz);
    expect(Math.abs(peak - (refHz + 84))).toBeLessThan(30);
  });
});

// A periodogram bin of white noise: exponentially distributed power, in dB.
function noiseDb(bins, seed, floorDb = -90) {
  let s = seed >>> 0;
  const uniform = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) + 0.5) / 4294967296;
  return Float32Array.from({ length: bins }, () => floorDb + 10 * Math.log10(-Math.log(uniform())));
}

describe('Signals in view: a noise-floor threshold', () => {
  it('lists no noise peaks in raw white noise', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const db = noiseDb(8192, seed);
      expect(findSignals(db), `seed ${seed}`).toEqual([]);
      // The old rule (lowest bin + 6 dB) listed the noise itself: this data would have failed it.
      expect(findSignals(db, { floorDb: Math.min(...db), spreadDb: 0, minSnrDb: 6 }).length, `old rule, seed ${seed}`).toBeGreaterThan(10);
    }
  });

  it('lists every carrier about 20 dB over the floor, and only those', () => {
    const db = noiseDb(8192, 7);
    for (const bin of [1000, 3000, 6000]) { db[bin - 1] = -73; db[bin] = -70; db[bin + 1] = -73; }
    expect(findSignals(db).map(p => p.bin)).toEqual([1000, 3000, 6000]);
  });

  it('measures the floor inside the window only, and lists peaks inside it only', () => {
    const db = new Float32Array(1000).fill(-90);
    db.fill(-40, 0, 100);
    expect(estimateNoiseFloor(db, 200, 999).floorDb).toBeCloseTo(-90, 5);
    db[150] = -50;
    db[600] = -50;
    expect(findSignals(db, { loBin: 200, hiBin: 999 }).map(p => p.bin)).toEqual([600]);
  });
});

describe('estimateNoiseFloor edge cases', () => {
  it('takes a window of one, two or three bins without throwing', () => {
    const db = Float32Array.from([-90, -80, -70, -60]);
    expect(estimateNoiseFloor(db, 1, 1)).toEqual({ floorDb: -80, spreadDb: 0 });
    expect(estimateNoiseFloor(db, 1, 2).floorDb).toBe(-80);
    expect(Number.isFinite(estimateNoiseFloor(db, 0, 2).spreadDb)).toBe(true);
    expect(estimateNoiseFloor(db, 3, 1)).toEqual({ floorDb: -Infinity, spreadDb: 0 });
    expect(findSignals(db, { loBin: 1, hiBin: 2 })).toEqual([]);
  });

  it('ignores NaN bins and survives -Infinity ones', () => {
    const db = new Float32Array(200).fill(-90);
    db[10] = NaN;
    db[11] = NaN;
    db[12] = -Infinity;
    db[100] = -50;
    expect(estimateNoiseFloor(db)).toEqual({ floorDb: -90, spreadDb: 0 });
    expect(findSignals(db).map(p => p.bin)).toEqual([100]);
    const dead = new Float32Array(50).fill(-Infinity);
    expect(findSignals(dead)).toEqual([]);
    expect(findSignals(new Float32Array(50).fill(NaN))).toEqual([]);
  });

  it('on a window that is all signal the floor is the signal: nothing stands out', () => {
    const db = new Float32Array(300).fill(-40);
    for (let b = 0; b < 300; b += 7) db[b] = -39;
    expect(findSignals(db)).toEqual([]);
  });
});

describe('occupiedWidthHz (the -26 dB emission bandwidth round a peak)', () => {
  const RBW = 2400000 / 8192; // 293 Hz bins
  const floor = { floorDb: -100, spreadDb: 1, rbwHz: RBW };

  it('measures an 11 kHz plateau to within a bin', () => {
    const db = new Float32Array(400).fill(-100);
    const bins = Math.round(11000 / RBW);
    for (let b = 100; b < 100 + bins; b++) db[b] = -60;
    const width = occupiedWidthHz(db, 100 + (bins >> 1), floor);
    expect(Math.abs(width - 11000)).toBeLessThanOrEqual(RBW + 1);
  });

  it('keeps a lone carrier under 1.2 kHz', () => {
    const db = new Float32Array(400).fill(-100);
    db[200] = -60;
    db[199] = -62;
    db[201] = -63;
    expect(occupiedWidthHz(db, 200, floor)).toBeLessThanOrEqual(1200);
  });

  it('stops at -26 dB under the peak on a 20 dB ramp', () => {
    const db = new Float32Array(400).fill(-100);
    for (let b = 120; b < 280; b++) db[b] = -80; // the ramp: 20 dB over the floor
    db[199] = db[200] = db[201] = -50; // the peak: 30 dB over the ramp
    expect(occupiedWidthHz(db, 200, floor)).toBeCloseTo(3 * RBW, 6);
  });

  it('is at least one bin and never runs off the array', () => {
    const db = new Float32Array(8).fill(-100);
    db[0] = -60;
    expect(occupiedWidthHz(db, 0, floor)).toBeCloseTo(RBW, 6);
    expect(occupiedWidthHz(new Float32Array(8).fill(-60), 3, floor)).toBeCloseTo(8 * RBW, 6);
  });

  it('is bounded by the finder threshold when the peak is weak', () => {
    // 12 dB over the floor: -26 dB under it would reach the floor; the finder's
    // own threshold (floor + 10 dB) is the bound instead.
    const db = new Float32Array(100).fill(-100);
    for (let b = 40; b < 60; b++) db[b] = -95; // 5 dB over: below the threshold
    db[50] = -88;
    expect(occupiedWidthHz(db, 50, floor)).toBeCloseTo(RBW, 6);
  });
});

// The NFM transmitter: a 1 kHz tone at 3 kHz deviation is a line spectrum,
// Bessel lines (beta = 3) every 1 kHz round the carrier.
const BESSEL_J3 = [0.2601, 0.3391, 0.4861, 0.3091, 0.1320, 0.0430, 0.0114];

function lineSpectrum(centreBin, rbwHz, { size = 2048, carrierDb = -30 } = {}) {
  const db = new Float32Array(size).fill(-100);
  BESSEL_J3.forEach((j, n) => {
    for (const sign of n === 0 ? [1] : [-1, 1]) {
      const bin = centreBin + Math.round((sign * n * 1000) / rbwHz);
      db[bin] = Math.max(db[bin], carrierDb + 20 * Math.log10(j));
    }
  });
  return db;
}

describe('mergePeaks (one transmitter = one row, by the active VFO mode)', () => {
  const RBW = 2400000 / 8192;
  const merged = (db, mode, rbwHz = RBW) => mergePeaks(db, findSignals(db), { rbwHz, mode });
  const carrier = (db, bin, level = -50) => { db[bin] = level; db[bin - 1] = level - 4; db[bin + 1] = level - 4; };

  it('folds the lines of one NFM transmission into one row and widens it over them', () => {
    const db = lineSpectrum(1000, RBW, { size: 2048 });
    const peaks = findSignals(db);
    expect(peaks.length).toBeGreaterThan(2);
    const rows = mergePeaks(db, peaks, { rbwHz: RBW, mode: 'nfm' });
    expect(rows).toHaveLength(1);
    expect(rows[0].db).toBe(Math.max(...peaks.map(p => p.db)));
    expect(rows[0].spanHz).toBeGreaterThanOrEqual(6000);
  });

  it('puts the row on the power-weighted centre, the carrier of a symmetric FM spectrum', () => {
    const db = lineSpectrum(1000, RBW, { size: 2048 });
    const [row] = merged(db, 'nfm');
    expect(Math.abs(row.centreBin - 1000) * RBW).toBeLessThan(200);
  });

  it('keeps the centre when the strongest line alternates between frames', () => {
    const a = lineSpectrum(1000, RBW);
    const b = lineSpectrum(1000, RBW);
    // The +2 kHz line wins in one frame, the -2 kHz line in the other.
    a[1000 + Math.round(2000 / RBW)] += 0.3;
    b[1000 - Math.round(2000 / RBW)] += 0.3;
    const [ra] = merged(a, 'nfm');
    const [rb] = merged(b, 'nfm');
    expect(ra.bin).not.toBe(rb.bin);
    expect(Math.abs(ra.centreBin - rb.centreBin) * RBW).toBeLessThan(200);
  });

  it('keeps two MODULATED NFM stations (beta = 3 line spectra) 12.5 and 25 kHz apart as two rows', () => {
    for (const gapHz of [12500, 25000]) {
      const a = lineSpectrum(700, RBW);
      const b = lineSpectrum(700 + Math.round(gapHz / RBW), RBW);
      const db = a.map((v, i) => Math.max(v, b[i]));
      expect(merged(db, 'nfm'), `${gapHz} Hz`).toHaveLength(2);
    }
  });

  it('folds an NFM transmission whose weak lines dropped out (kept peaks 6 kHz apart) into one row', () => {
    // Carson: a 3 kHz deviation with a 3 kHz audio tone spans +-6 kHz; the finder may keep only the outer lines.
    const db = new Float32Array(2048).fill(-100);
    carrier(db, 700);
    carrier(db, 700 + Math.round(6000 / RBW));
    expect(merged(db, 'nfm')).toHaveLength(1);
  });

  it('keeps two NFM stations 12.5 kHz apart, and 25 kHz apart, as two rows', () => {
    for (const gapHz of [12500, 25000]) {
      const db = new Float32Array(2048).fill(-100);
      carrier(db, 700);
      carrier(db, 700 + Math.round(gapHz / RBW));
      expect(merged(db, 'nfm'), `${gapHz} Hz`).toHaveLength(2);
    }
  });

  it('keeps AM stations 5 kHz apart as two rows, four on a 5 kHz grid as four', () => {
    const fine = 2400000 / 32768; // 73 Hz bins: 5 kHz is 68 bins apart
    const pair = new Float32Array(8192).fill(-100);
    carrier(pair, 3000);
    carrier(pair, 3000 + Math.round(5000 / fine));
    expect(merged(pair, 'am', fine)).toHaveLength(2);
    const grid = new Float32Array(8192).fill(-100);
    for (let k = 0; k < 4; k++) carrier(grid, 3000 + Math.round((k * 5000) / fine));
    expect(merged(grid, 'am', fine)).toHaveLength(4);
    for (const mode of ['sam', 'dsb', 'usb', 'lsb', 'cw', 'raw']) expect(merged(grid, mode, fine), mode).toHaveLength(4);
  });

  it('folds the maxima of one WFM broadcast (5 to 9 kHz apart over 180 kHz) into one row as wide as it', () => {
    const db = new Float32Array(16384).fill(-100);
    const span = Math.round(180000 / RBW);
    const start = 1500;
    for (let b = start; b < start + span; b++) db[b] = -70;
    for (let b = start + 8, k = 0; b < start + span - 8; b += Math.round(((k++ % 3) * 2000 + 5000) / RBW)) carrier(db, b, -50);
    const rows = merged(db, 'wfm');
    expect(rows).toHaveLength(1);
    expect(rows[0].spanHz).toBeGreaterThan(150000);
    expect(rows[0].spanHz).toBeLessThan(200000);
    expect(Math.abs(rows[0].centreBin - (start + span / 2))).toBeLessThan(span * 0.15);
  });

  it('does not chain WFM stations 200 kHz apart', () => {
    const db = new Float32Array(4096).fill(-100);
    carrier(db, 1000);
    carrier(db, 1000 + Math.round(200000 / RBW));
    expect(merged(db, 'wfm')).toHaveLength(2);
  });

  it('does not let a hull-capped neighbour pull the centre or the span of a WFM group', () => {
    // 15 maxima 20 kHz apart: the first 13 fit the 250 kHz hull cap, the last two start the next group.
    const db = new Float32Array(16384).fill(-100);
    const stepBins = 20000 / RBW;
    const start = 2000;
    for (let k = 0; k < 15; k++) carrier(db, Math.round(start + k * stepBins));
    const rows = merged(db, 'wfm');
    expect(rows).toHaveLength(2);
    const trueCentre = start + 6 * stepBins;
    expect(Math.abs(rows[0].centreBin - trueCentre)).toBeLessThan(3);
    expect(rows[0].spanHz).toBeLessThanOrEqual(250000);
    expect(rows[1].loBin).toBeGreaterThan(rows[0].hiBin);
  });

  it('stays sane on a wide view (bins over 5 kHz): nothing merges', () => {
    const wide = 48000;
    const db = new Float32Array(400).fill(-100);
    carrier(db, 100);
    carrier(db, 110);
    carrier(db, 300);
    for (const mode of ['nfm', 'wfm', 'am']) {
      expect(mergePeaks(db, findSignals(db), { rbwHz: wide, mode }).map(r => r.bin), mode).toEqual([100, 110, 300]);
    }
  });

  it('leaves single carriers alone', () => {
    const db = new Float32Array(400).fill(-100);
    db[100] = -50;
    db[300] = -50;
    expect(merged(db, 'nfm').map(p => p.bin)).toEqual([100, 300]);
  });
});

// The frequency-axis ticks are spaced by the label
// as drawn, and none sits so close to an edge that its label would have to
// be pushed inward (in full screen at 1440 px a label clamped at the start
// edge was drawn over the next one).
import { freqTicks as pickFreqTicks } from '@/sdr/spectrumView';

describe('freqTicks from the measured label width', () => {
  const px = (f, lo, hi, w) => ((f - lo) / (hi - lo)) * w;
  it('a wide label spaces the ticks by its width plus 8 px, at every size', () => {
    for (const [lo, hi, w] of [[143_700_000, 146_100_000, 1388], [143_700_000, 146_100_000, 600], [1_089_000_000, 1_091_400_000, 900]]) {
      const { ticks } = pickFreqTicks(lo, hi, w, 54, { labelPx: 80, edgePx: 40 });
      expect(ticks.length).toBeGreaterThan(1);
      for (let i = 1; i < ticks.length; i++) expect(px(ticks[i], lo, hi, w) - px(ticks[i - 1], lo, hi, w)).toBeGreaterThanOrEqual(88);
      for (const f of ticks) {
        expect(px(f, lo, hi, w)).toBeGreaterThanOrEqual(40);
        expect(px(f, lo, hi, w)).toBeLessThanOrEqual(w - 40);
      }
    }
  });

  it('without a label width it keeps the old 54 px spacing and every tick', () => {
    expect(pickFreqTicks(143_700_000, 146_100_000, 1388)).toEqual(pickFreqTicks(143_700_000, 146_100_000, 1388, 54, {}));
  });
});
