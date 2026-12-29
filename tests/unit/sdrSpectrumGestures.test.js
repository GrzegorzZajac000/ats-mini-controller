/* Contract: the spectrum's wheel and drag arithmetic. A wheel burst
 * turns into whole steps (one per notch's worth, whatever the device's
 * delta unit), the axis zooms around the pointer, a drag pans by pixels and
 * the bandwidth walks its mode's presets. */
import { describe, expect, it } from 'vitest';
import {
  createAxisLock,
  createWheelAccumulator,
  panByPixels,
  passbandShiftApplies,
  stepBandwidth,
  wheelPixels,
  zoomAround,
} from '@/sdr/spectrumGestures';

const wheel = (deltaY, extra = {}) => ({ deltaY, deltaX: 0, deltaMode: 0, shiftKey: false, ...extra });

describe('spectrum gestures', () => {
  it('turns wheel deltas into whole steps', () => {
    const acc = createWheelAccumulator();
    expect(acc.push(wheel(100))).toBe(-1);
    expect(acc.push(wheel(-100))).toBe(1);
    expect([10, 30, 40, 25].map(d => acc.push(wheel(d)))).toEqual([0, 0, 0, -1]); // a trackpad burst, +5 left over
    expect(acc.push(wheel(-3, { deltaMode: 1 }))).toBe(1); // the sign changed: the +5 is dropped; 3 lines = 100 px
    expect(acc.push(wheel(0, { deltaX: 100, shiftKey: true }))).toBe(-1); // Shift+wheel arrives as deltaX
  });

  it('counts a page as one notch, a big flick as several, and forgets a remainder on reset', () => {
    const acc = createWheelAccumulator();
    expect(acc.push(wheel(1, { deltaMode: 2 }))).toBe(-1);
    expect(acc.push(wheel(-250))).toBe(2); // two notches, 50 px kept
    expect(acc.push(wheel(-50))).toBe(1);
    acc.push(wheel(-60));
    acc.reset();
    expect(acc.push(wheel(-60))).toBe(0); // the 60 before the reset is gone
    // Without Shift a horizontal delta is not this accumulator's axis.
    expect(createWheelAccumulator().push(wheel(0, { deltaX: 300 }))).toBe(0);
    // A narrower notch for a finer gesture.
    expect(createWheelAccumulator({ notchPx: 50 }).push(wheel(100))).toBe(-2);
  });

  it('drops a remainder after a pause: a burst ends 250 ms after its last event', () => {
    const acc = createWheelAccumulator();
    expect(acc.push(wheel(60, { timeStamp: 1_000 }))).toBe(0);
    expect(acc.push(wheel(39, { timeStamp: 1_200 }))).toBe(0); // 99 px, inside the burst
    expect(acc.push(wheel(1, { timeStamp: 61_200 }))).toBe(0); // a minute later: the 99 px are gone
    expect(acc.push(wheel(99, { timeStamp: 61_300 }))).toBe(-1); // the new burst's own 100 px
    expect(acc.push(wheel(60, { timeStamp: 61_400 }))).toBe(0);
    expect(acc.push(wheel(40, { timeStamp: 61_650 }))).toBe(-1); // 250 ms is still the same burst
    expect(acc.push(wheel(60, { timeStamp: 70_000 }))).toBe(0);
    expect(acc.push(wheel(40, { timeStamp: 70_251 }))).toBe(0); // 251 ms is not
  });

  it('counts a whole notch from wheelDelta: a macOS mouse sends ~4 px per notch', () => {
    const acc = createWheelAccumulator();
    expect(acc.push(wheel(4.000244140625, { wheelDeltaY: -120 }))).toBe(-1); // a slow notch down
    expect(acc.push(wheel(-4.000244140625, { wheelDeltaY: 120 }))).toBe(1);
    expect(acc.push(wheel(-17.3, { wheelDeltaY: 240 }))).toBe(2); // accelerated: fractional px, two notches
    expect(acc.push(wheel(41.25, { wheelDeltaY: -360 }))).toBe(-3);
    expect(acc.push(wheel(-0.75, { wheelDeltaY: 120 }))).toBe(1); // however small the pixels, one notch is one step
    // A trackpad's wheelDelta is no multiple of 120: its pixels count.
    expect(acc.push(wheel(30, { wheelDeltaY: -90 }))).toBe(0);
    expect(acc.push(wheel(70, { wheelDeltaY: -210 }))).toBe(-1);
    // A notch clears what pixels left over, so it never counts twice.
    acc.push(wheel(-80, { wheelDeltaY: 0 }));
    expect(acc.push(wheel(-4, { wheelDeltaY: 120 }))).toBe(1);
    expect(acc.push(wheel(-20))).toBe(0);
    // Under Shift the horizontal wheelDelta is the notch.
    expect(createWheelAccumulator().push(wheel(0, { deltaX: 4, wheelDeltaX: -120, shiftKey: true }))).toBe(-1);
  });

  it('keeps a trackpad on pixels: Chrome gives it wheelDelta = −3 × px, a multiple of 120 every 40 px', () => {
    const acc = createWheelAccumulator();
    expect(acc.push(wheel(40, { wheelDeltaY: -120 }))).toBe(0); // 40 px, not a notch
    expect(acc.push(wheel(80, { wheelDeltaY: -240 }))).toBe(-1); // 120 px: one step, 20 px left
    expect(acc.push(wheel(120, { wheelDeltaY: -360 }))).toBe(-1); // 140 px: one step (not three notches), 40 px left
    expect(acc.push(wheel(160, { wheelDeltaY: -480 }))).toBe(-2); // 200 px: two steps, not four notches
    // Mouse notches still take the notch path: macOS (~4 px) and Windows/Linux (100 px).
    const mouse = createWheelAccumulator();
    expect(mouse.push(wheel(4.000244140625, { wheelDeltaY: -120 }))).toBe(-1);
    expect(mouse.push(wheel(100, { wheelDeltaY: -120 }))).toBe(-1);
    expect(mouse.push(wheel(-26.5, { wheelDeltaY: 360 }))).toBe(3); // accelerated, fractional
    // Lines are no trackpad: 40 lines with −120 is a notch (the guard is for pixels only).
    expect(mouse.push(wheel(40, { deltaMode: 1, wheelDeltaY: -120 }))).toBe(-1);
    // Under Shift the horizontal pixels decide the same way.
    const shift = createWheelAccumulator();
    expect(shift.push(wheel(0, { deltaX: 40, wheelDeltaX: -120, shiftKey: true }))).toBe(0);
    expect(shift.push(wheel(0, { deltaX: 60, wheelDeltaX: -180, shiftKey: true }))).toBe(-1);
  });

  it('under Shift follows the dominant axis, locked for the burst', () => {
    const acc = createWheelAccumulator();
    // Mostly sideways first: x counts, and keeps counting while the burst lasts.
    expect(acc.push(wheel(30, { deltaX: 100, shiftKey: true, timeStamp: 0 }))).toBe(-1);
    expect(acc.push(wheel(100, { deltaX: 10, shiftKey: true, timeStamp: 50 }))).toBe(0); // 10 px of x, not 100 of y
    expect(acc.push(wheel(100, { deltaX: 90, shiftKey: true, timeStamp: 100 }))).toBe(-1);
    // After a pause the next burst picks its own axis.
    expect(acc.push(wheel(100, { deltaX: 10, shiftKey: true, timeStamp: 1_000 }))).toBe(-1);
  });

  it('locks a burst to one axis, so a diagonal swipe does one thing', () => {
    const lock = createAxisLock();
    expect(lock.axis(wheel(4, { deltaX: 50, timeStamp: 0 }))).toBe('x');
    expect(lock.axis(wheel(60, { deltaX: 20, timeStamp: 16 }))).toBe('x'); // drifted vertical, still x
    expect(lock.axis(wheel(60, { deltaX: 20, timeStamp: 400 }))).toBe('y'); // a new burst
    expect(lock.axis(wheel(0, { deltaX: 0, timeStamp: 1_000 }))).toBe('y'); // nothing moved: no lock taken
    expect(lock.axis(wheel(1, { deltaX: 9, timeStamp: 1_010 }))).toBe('x');
    lock.reset();
    expect(lock.axis(wheel(9, { deltaX: 1, timeStamp: 1_020 }))).toBe('y');
  });

  it('normalises a delta to pixels per axis', () => {
    expect(wheelPixels(wheel(3, { deltaMode: 1 })).y).toBe(100);
    expect(wheelPixels(wheel(0, { deltaX: -1, deltaMode: 2 })).x).toBe(-100);
    expect(wheelPixels(wheel(0, { deltaX: 40 }))).toEqual({ x: 40, y: 0 });
  });

  it('zooms around the pointer: the frequency under it stays put', () => {
    const next = zoomAround({ centerHz: 145_500_000, widthHz: 2_400_000 }, 145_800_000, 0.5);
    expect(next.widthHz).toBe(1_200_000);
    expect((145_800_000 - (next.centerHz - next.widthHz / 2)) / next.widthHz).toBeCloseTo(0.625, 6);
    const out = zoomAround({ centerHz: 100_000_000, widthHz: 600_000 }, 100_000_000, 2);
    expect(out).toEqual({ centerHz: 100_000_000, widthHz: 1_200_000 });
  });

  it('pans by pixels: dragging right moves the view down in frequency', () => {
    expect(panByPixels({ centerHz: 145_500_000, widthHz: 600_000 }, 100, 1000)).toBe(145_440_000);
    expect(panByPixels({ centerHz: 145_500_000, widthHz: 600_000 }, -100, 1000)).toBe(145_560_000);
    // An unmeasured (0 px) track never pans by Infinity.
    expect(panByPixels({ centerHz: 145_500_000, widthHz: 600_000 }, 100, 0)).toBe(145_500_000);
  });

  it('steps the bandwidth through the presets', () => {
    expect(stepBandwidth('nfm', 12_500, 1)).toBe(25_000);
    expect(stepBandwidth('nfm', 12_500, -1)).toBe(8_330);
    expect(stepBandwidth('nfm', 25_000, 1)).toBe(25_000);
    expect(stepBandwidth('nfm', 10_000, 1)).toBe(12_500);
    expect(stepBandwidth('nfm', 10_000, -1)).toBe(8_330);
    expect(stepBandwidth('nfm', 6_250, -1)).toBe(6_250);
    // A custom width past an end never moves the wrong way: it stays.
    expect(stepBandwidth('nfm', 40_000, 1)).toBe(40_000);
    expect(stepBandwidth('nfm', 40_000, -1)).toBe(25_000);
    expect(stepBandwidth('nfm', 5_000, -1)).toBe(5_000);
    expect(stepBandwidth('nfm', 5_000, 1)).toBe(6_250);
    expect(stepBandwidth('usb', 2_700, 1)).toBe(3_000);
  });

  it('shifts the passband only in the filter modes', () => {
    expect(['usb', 'lsb', 'am', 'sam', 'dsb', 'cw', 'cwr'].every(passbandShiftApplies)).toBe(true);
    expect(['nfm', 'wfm', 'raw', 'iq'].some(passbandShiftApplies)).toBe(false);
  });
});
