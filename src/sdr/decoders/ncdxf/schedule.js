// App code (not a port).
// NCDXF/IARU International Beacon Project schedule
// (ncdxf.org/beacon,
// the IARU beacon pages, cross-checked with two secondary lists).
//   - five frequencies, 14.100 18.110 21.150 24.930 28.200 MHz;
//   - 18 beacons in a fixed order, a 10 s slot each, a 180 s cycle starting at
//     minute :00 UTC with 4U1UN on 14.100 MHz; at the end of a slot a beacon
//     steps to the next higher band and the next beacon takes the band it left,
//     so the beacon on frequency f in slot s is (s - f) mod 18;
//   - a slot is the call sign at 22 wpm, then four one-second dashes at 100 W,
//     10 W, 1 W and 100 mW.
// Inside a slot the sources give no times: the dash windows below are the
// working convention: call sign
// from 0 s, dashes at 4-5, 5.5-6.5, 7-8 and 8.5-9.5 s.
// Pure: a function of the UTC milliseconds it is given, never of a clock.
export const NCDXF_FREQS_HZ = Object.freeze([14_100_000, 18_110_000, 21_150_000, 24_930_000, 28_200_000]);
export const NCDXF_BEACON_CALLS = Object.freeze([
  '4U1UN', 'VE8AT', 'W6WX', 'KH6RS', 'ZL6B', 'VK6RBP', 'JA2IGY', 'RR9O', 'VR2B', '4S7B', 'ZS6DN', '5Z4B', '4X6TU', 'OH2B', 'CS3B', 'LU4AA', 'OA4B', 'YV5B',
]);
export const NCDXF_SLOT_MS = 10_000;
export const NCDXF_CYCLE_MS = 180_000;
/** Dash windows inside a slot, ms from its start. */
export const NCDXF_DASH_WINDOWS_MS = Object.freeze([[4000, 5000], [5500, 6500], [7000, 8000], [8500, 9500]].map(w => Object.freeze(w)));
/** Power of the call sign / first dash and of each dash after it, watts. */
export const NCDXF_POWER_W = Object.freeze([100, 10, 1, 0.1]);
/** A dial this near a beacon frequency counts as on it (a CW VFO sits one pitch from the carrier). */
export const NCDXF_DIAL_TOLERANCE_HZ = 3000;

/** The index (0-4) of the beacon frequency `freqHz` is on or near, else -1. */
export function frequencyIndex(freqHz) {
  if (!Number.isFinite(freqHz)) return -1;
  let best = -1;
  let bestErr = Infinity;
  NCDXF_FREQS_HZ.forEach((f, i) => {
    const err = Math.abs(freqHz - f);
    if (err <= NCDXF_DIAL_TOLERANCE_HZ && err < bestErr) { best = i; bestErr = err; }
  });
  return best;
}

/**
 * The beacon on `freqHz` at UTC epoch `atMs`, or null off the five frequencies:
 * { index, call, slotStartMs, dashWindowsMs: [[from, to] x 4] } (dash windows
 * in ms from the slot start).
 */
export function beaconAt(atMs, freqHz) {
  const fi = frequencyIndex(freqHz);
  if (fi < 0 || !Number.isFinite(atMs)) return null;
  const slotStartMs = Math.floor(atMs / NCDXF_SLOT_MS) * NCDXF_SLOT_MS;
  const slot = Math.floor((((atMs % NCDXF_CYCLE_MS) + NCDXF_CYCLE_MS) % NCDXF_CYCLE_MS) / NCDXF_SLOT_MS);
  const index = (((slot - fi) % 18) + 18) % 18;
  return { index, call: NCDXF_BEACON_CALLS[index], slotStartMs, dashWindowsMs: NCDXF_DASH_WINDOWS_MS.map(w => [...w]) };
}
