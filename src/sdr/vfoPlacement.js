// Where a new VFO goes. App code (not a port).
//
// "Add VFO" used to create the new VFO on the active one's frequency: six
// tabs read "145.500.000 NFM" and the spectrum showed one line. The rules,
// in order:
//   1. the strongest signal in view that no VFO's passband covers, snapped
//      to the active VFO's step ('signal');
//   2. the view centre, snapped, when no VFO is within one active bandwidth
//      of it ('centre');
//   3. the active VFO's frequency + 2 × its bandwidth, then − 2 ×, + 4 ×,
//      − 4 × …, the first that is inside the capture and free ('next').
// When even those are taken (a narrow capture full of wide VFOs), the
// nearest snapped slot inside the capture outside every passband, then the
// nearest one no VFO sits on: never a VFO's exact frequency.
// Pure: the Add button hands in what it read from the service.

import { binToFreq, estimateNoiseFloor, findSignals, freqToBin, mergePeaks } from './spectrumView.js';

// Rule 3 tries ± k × bandwidth up to this k; past it the fallback decides.
// A 2.4 MHz capture with a 6.25 kHz VFO needs k ≈ 200 to reach its edge.
const MAX_MULTIPLE = 1000;

/**
 * The peaks of one display frame inside the view, merged by the active VFO's
 * mode the way the Signals-in-view grid merges them (one transmitter, one
 * peak, at its power-weighted centre): `[{ freqHz, db }]`. A hopping scan's
 * frame is not a picture of the view: none.
 */
export function peaksFromFrame(frame, view, mode) {
  if (!frame?.db || frame.hopping) return [];
  const { db, fftSize, sampleRate, centerHz } = frame;
  const rbwHz = frame.rbwHz ?? sampleRate / fftSize;
  const loBin = Math.max(0, freqToBin(view.centerHz - view.widthHz / 2, fftSize, sampleRate, centerHz));
  const hiBin = Math.min(db.length - 1, freqToBin(view.centerHz + view.widthHz / 2, fftSize, sampleRate, centerHz));
  const { floorDb, spreadDb } = estimateNoiseFloor(db, loBin, hiBin);
  const peaks = mergePeaks(db, findSignals(db, { loBin, hiBin, floorDb, spreadDb }), { rbwHz, mode });
  return peaks.map(peak => ({
    freqHz: Math.round(binToFreq(peak.centreBin, fftSize, sampleRate, centerHz)),
    db: peak.db,
  }));
}

/**
 * @param {object} args
 * @param {Array<{freqHz:number, bandwidth:number}>} args.vfos every VFO
 * @param {{freqHz:number, bandwidth:number, stepHz:number}} args.active the active VFO
 * @param {Array<{freqHz:number, db:number}>} args.peaks the signals in view
 * @param {{centerHz:number, widthHz:number}} args.view the spectrum's view
 * @param {{centerHz:number, widthHz:number}} args.capture the capture
 * @returns {{ freqHz: number, reason: 'signal'|'centre'|'next' }}
 */
export function placeNewVfo({ vfos, active, peaks = [], view, capture }) {
  const step = active.stepHz > 0 ? active.stepHz : 1;
  const bandwidth = active.bandwidth > 0 ? active.bandwidth : step;
  const snap = hz => Math.round(hz / step) * step;
  const lo = Math.max(0, capture.centerHz - capture.widthHz / 2);
  const hi = capture.centerHz + capture.widthHz / 2;
  const inCapture = hz => hz >= lo && hz <= hi;
  const viewLo = view.centerHz - view.widthHz / 2;
  const viewHi = view.centerHz + view.widthHz / 2;
  // Inside a VFO's passband (its own bandwidth, centred on it).
  const covered = hz => vfos.some(v => Math.abs(hz - v.freqHz) <= v.bandwidth / 2);
  // Within one active bandwidth of a VFO: a new VFO there would overlap.
  const crowded = hz => vfos.some(v => Math.abs(hz - v.freqHz) < bandwidth);

  // 1. The strongest free signal in view.
  const strongestFirst = peaks
    .filter(p => Number.isFinite(p?.freqHz) && Number.isFinite(p?.db) && p.freqHz >= viewLo && p.freqHz <= viewHi)
    .sort((a, b) => b.db - a.db);
  for (const peak of strongestFirst) {
    if (covered(peak.freqHz)) continue;
    const hz = snap(peak.freqHz);
    if (inCapture(hz) && !covered(hz)) return { freqHz: hz, reason: 'signal' };
  }

  // 2. The middle of the view.
  const centre = snap(view.centerHz);
  if (inCapture(centre) && !crowded(centre)) return { freqHz: centre, reason: 'centre' };

  // 3. Next to the active VFO, alternating sides, widening.
  const reach = Math.abs(active.freqHz - capture.centerHz) + capture.widthHz;
  const last = Math.min(MAX_MULTIPLE, Math.ceil(reach / bandwidth) + 2);
  for (let k = 2; k <= last; k += 2) {
    for (const sign of [1, -1]) {
      const hz = snap(active.freqHz + sign * k * bandwidth);
      if (inCapture(hz) && !crowded(hz)) return { freqHz: hz, reason: 'next' };
    }
  }

  return { freqHz: nearestFreeSlot({ vfos, active, step, snap, inCapture, covered }), reason: 'next' };
}

// Every candidate taken: the snapped slot nearest the active VFO just past
// some passband's edge (the nearest point outside a union of passbands is
// next to one of its edges), above before below on a tie; with no such slot
// inside the capture, the nearest snapped slot no VFO sits on.
function nearestFreeSlot({ vfos, active, step, snap, inCapture, covered }) {
  const from = active.freqHz;
  const byDistance = (a, b) => Math.abs(a - from) - Math.abs(b - from) || b - a;
  const edges = [];
  for (const v of vfos) {
    edges.push(Math.floor((v.freqHz + v.bandwidth / 2) / step + 1) * step);
    edges.push(Math.ceil((v.freqHz - v.bandwidth / 2) / step - 1) * step);
  }
  const clear = edges.filter(hz => inCapture(hz) && !covered(hz)).sort(byDistance);
  if (clear.length) return clear[0];
  const taken = new Set(vfos.map(v => v.freqHz));
  const base = snap(from);
  // At most one VFO per slot: MAX_VFOS + 1 tries on each side always find one.
  for (let n = 1; n <= vfos.length + 1; n++) {
    for (const hz of [base + n * step, base - n * step]) {
      if (inCapture(hz) && !taken.has(hz)) return hz;
    }
  }
  for (let n = 0; n <= vfos.length + 1; n++) {
    const hz = base + n * step;
    if (!taken.has(hz)) return hz;
  }
  return base + step;
}
