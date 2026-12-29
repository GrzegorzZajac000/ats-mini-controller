import { describe, expect, it } from 'vitest';
import { peaksFromFrame, placeNewVfo } from '@/sdr/vfoPlacement';

// A new VFO's frequency, in order: (1) the strongest signal in
// view outside every VFO's passband, snapped to the active step; (2) the
// view centre when no VFO is within one active bandwidth of it; (3) the
// active VFO ± 2, 4, 6 … bandwidths, the first free one inside the capture.
// Never a VFO's exact frequency.

const vfo = (id, freqHz, bandwidth = 12_500, stepHz = 12_500) => ({ id, freqHz, bandwidth, stepHz, mode: 'nfm' });
const capture = { centerHz: 145_000_000, widthHz: 2_400_000 }; // 143.8 … 146.2 MHz
const view = { centerHz: 145_000_000, widthHz: 2_400_000 };

describe('placeNewVfo', () => {
  it('rule 1: the strongest peak that no VFO covers, snapped to the active step', () => {
    const active = vfo('A', 145_500_000);
    const peaks = [
      { freqHz: 145_502_000, db: -20 }, // inside A's passband: taken
      { freqHz: 144_803_100, db: -35 }, // strongest free one → 144.800
      { freqHz: 145_626_000, db: -50 },
    ];
    expect(placeNewVfo({ vfos: [active], active, peaks, view, capture }))
      .toEqual({ freqHz: 144_800_000, reason: 'signal' });
  });

  it('rule 1 skips a peak another VFO covers, and one that snaps onto a VFO', () => {
    const active = vfo('A', 145_500_000);
    const other = vfo('B', 144_800_000);
    const peaks = [
      { freqHz: 144_801_000, db: -10 }, // inside B
      { freqHz: 145_513_000, db: -12 }, // outside A's ±6.25 kHz; snaps to 145.5125
      { freqHz: 145_625_000, db: -40 },
    ];
    expect(placeNewVfo({ vfos: [active, other], active, peaks, view, capture }))
      .toEqual({ freqHz: 145_512_500, reason: 'signal' });
    // A 25 kHz step: 145.512 is outside A's passband but snaps onto A
    // itself, so the next one wins.
    const coarse = { ...active, stepHz: 25_000 };
    const near = [{ freqHz: 145_512_000, db: -10 }, { freqHz: 145_625_000, db: -40 }];
    expect(placeNewVfo({ vfos: [coarse, other], active: coarse, peaks: near, view, capture }))
      .toEqual({ freqHz: 145_625_000, reason: 'signal' });
  });

  it('rule 1 ignores peaks outside the view or the capture', () => {
    const active = vfo('A', 145_500_000);
    const narrowView = { centerHz: 145_000_000, widthHz: 200_000 };
    const peaks = [{ freqHz: 145_625_000, db: -10 }];
    expect(placeNewVfo({ vfos: [active], active, peaks, view: narrowView, capture }))
      .toEqual({ freqHz: 145_000_000, reason: 'centre' });
  });

  it('rule 2: no free peak, the view centre (snapped) when no VFO is within one bandwidth of it', () => {
    const active = vfo('A', 145_500_000);
    const offGrid = { centerHz: 145_006_000, widthHz: 1_000_000 };
    expect(placeNewVfo({ vfos: [active], active, peaks: [], view: offGrid, capture }))
      .toEqual({ freqHz: 145_000_000, reason: 'centre' });
  });

  it('rule 3: a VFO near the centre → active + 2 bandwidths, then − 2, + 4 …', () => {
    const active = vfo('A', 145_000_000);
    expect(placeNewVfo({ vfos: [active], active, peaks: [], view, capture }))
      .toEqual({ freqHz: 145_025_000, reason: 'next' });
    // + 2 × taken by B: − 2 ×.
    const b = vfo('B', 145_025_000);
    expect(placeNewVfo({ vfos: [active, b], active, peaks: [], view, capture }))
      .toEqual({ freqHz: 144_975_000, reason: 'next' });
    // ± 2 × taken: + 4 ×.
    const c = vfo('C', 144_975_000);
    expect(placeNewVfo({ vfos: [active, b, c], active, peaks: [], view, capture }))
      .toEqual({ freqHz: 145_050_000, reason: 'next' });
  });

  it('rule 3 stays inside the capture: at its top edge it goes down', () => {
    const active = vfo('A', 146_190_000, 12_500, 10_000);
    const edgeView = { centerHz: 146_190_000, widthHz: 20_000 };
    expect(placeNewVfo({ vfos: [active], active, peaks: [], view: edgeView, capture }))
      .toEqual({ freqHz: 146_170_000, reason: 'next' });
  });

  it('rule 3 snaps to the step: 2 × 8 kHz from an AM VFO on a 5 kHz grid', () => {
    const active = { id: 'A', freqHz: 9_610_000, bandwidth: 8_000, stepHz: 5_000, mode: 'am' };
    const hf = { centerHz: 9_610_000, widthHz: 2_400_000 };
    expect(placeNewVfo({ vfos: [active], active, peaks: [], view: hf, capture: hf }))
      .toEqual({ freqHz: 9_625_000, reason: 'next' });
  });

  it('a full capture: every candidate taken → the nearest free slot inside, never a VFO\'s frequency', () => {
    // A 100 kHz capture with WFM VFOs every 50 kHz: every ± k × 400 kHz
    // candidate is outside, so the nearest snapped slot clear of every
    // passband wins; when there is none, the nearest slot no VFO sits on.
    const tiny = { centerHz: 100_000_000, widthHz: 100_000 };
    const wide = (id, hz) => ({ id, freqHz: hz, bandwidth: 40_000, stepHz: 5_000, mode: 'wfm' });
    const a = wide('A', 100_000_000);
    const b = wide('B', 99_950_000);
    // Clear of A (±20 kHz) and B (99.93 … 99.97): 100.025 is the nearest.
    expect(placeNewVfo({ vfos: [a, b], active: a, peaks: [], view: tiny, capture: tiny }))
      .toEqual({ freqHz: 100_025_000, reason: 'next' });
    // Passbands cover the whole capture: the nearest slot no VFO sits on.
    const c = wide('C', 100_040_000);
    const d = wide('D', 99_990_000);
    const full = placeNewVfo({ vfos: [a, b, c, d], active: a, peaks: [], view: tiny, capture: tiny });
    expect(full.reason).toBe('next');
    expect([a, b, c, d].map(v => v.freqHz)).not.toContain(full.freqHz);
    expect(Math.abs(full.freqHz - tiny.centerHz)).toBeLessThanOrEqual(tiny.widthHz / 2);
    expect(full.freqHz).toBe(100_005_000);
  });
});

describe('placeNewVfo at the capture\'s edge', () => {
  it('a view reaching past the capture: a peak in view but outside the capture is skipped; the centre is inside', () => {
    const active = vfo('A', 145_000_000);
    const edgeView = { centerHz: 146_150_000, widthHz: 200_000 }; // 146.05 … 146.25, past 146.2
    const peaks = [{ freqHz: 146_225_000, db: -10 }];
    expect(placeNewVfo({ vfos: [active], active, peaks, view: edgeView, capture }))
      .toEqual({ freqHz: 146_150_000, reason: 'centre' });
  });

  it('a view centred outside the capture: next to the active VFO, inside', () => {
    const active = vfo('A', 146_190_000);
    const outView = { centerHz: 146_300_000, widthHz: 400_000 };
    const placed = placeNewVfo({ vfos: [active], active, peaks: [], view: outView, capture });
    expect(placed.reason).toBe('next');
    // + 2 × 12.5 kHz is past 146.2; − 2 × (146.165) is inside, snapped to the 12.5 kHz grid.
    expect(placed.freqHz).toBe(146_162_500);
  });
});

describe('peaksFromFrame', () => {
  // A flat −100 dB floor with two carriers: the finder, merged by mode.
  const frame = (bins) => {
    const fftSize = 1024;
    const db = new Float32Array(fftSize).fill(-100);
    for (const [bin, level] of bins) db[bin] = level;
    return { db, fftSize, sampleRate: 1_024_000, centerHz: 145_000_000, rbwHz: 1000 };
  };

  it('lists the carriers in the view with their frequency and level', () => {
    const peaks = peaksFromFrame(frame([[612, -30], [400, -50]]), view, 'am');
    expect(peaks).toEqual(expect.arrayContaining([
      { freqHz: 145_100_000, db: -30 },
      { freqHz: 144_888_000, db: -50 },
    ]));
  });

  it('a noisy floor and an NFM carrier with its tone\'s sidebands: one peak on the carrier, and the VFO goes there', () => {
    // 2048 bins of 1 kHz, a floor of −100 dB ± 3 dB (a fixed pseudo-random
    // sequence), the carrier at +200 kHz and two sidebands 6 kHz either side.
    const fftSize = 2048;
    const sampleRate = 2_048_000;
    const db = new Float32Array(fftSize);
    let seed = 12345;
    for (let i = 0; i < fftSize; i++) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      db[i] = -100 + ((seed / 2147483648) * 6 - 3);
    }
    const carrier = fftSize / 2 + 200;
    db[carrier] = -30;
    db[carrier - 6] = -38;
    db[carrier + 6] = -38;
    const frame = { db, fftSize, sampleRate, centerHz: 145_000_000, rbwHz: 1000 };
    const peaks = peaksFromFrame(frame, view, 'nfm');
    expect(peaks).toHaveLength(1);
    expect(Math.abs(peaks[0].freqHz - 145_200_000)).toBeLessThanOrEqual(1000);
    const active = vfo('A', 145_500_000);
    expect(placeNewVfo({ vfos: [active], active, peaks, view, capture }))
      .toEqual({ freqHz: 145_200_000, reason: 'signal' });
    // In AM the same lines are three transmitters (no merge), the strongest the carrier.
    expect(peaksFromFrame(frame, view, 'am')).toHaveLength(3);
  });

  it('nothing without a frame, or a hopping one', () => {
    expect(peaksFromFrame(null, view, 'nfm')).toEqual([]);
    expect(peaksFromFrame({ ...frame([[612, -30]]), hopping: true }, view, 'nfm')).toEqual([]);
  });
});
