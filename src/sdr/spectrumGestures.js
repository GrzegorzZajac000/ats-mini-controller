// App code (not a port).
//
// The spectrum's wheel and drag arithmetic: wheel
// deltas into whole steps, zoom around a frequency, pan by pixels and the
// bandwidth presets in order. Pure functions, no DOM: SpectrumScreen owns
// the listeners and the service calls.

import { bandwidthForMode } from './tuning.js';

// One notch of a classic mouse wheel, in CSS pixels (what Chromium reports
// for a notch at 100 % zoom on Windows and Linux). A trackpad sends the same
// distance as a burst of small deltas; it steps once per notch's worth, not
// once per event.
export const WHEEL_NOTCH_PX = 100;
// deltaMode 1 (lines): three lines make one notch. deltaMode 2 (pages):
// one page is one notch (a page of frequency would be meaningless).
const LINE_PX = WHEEL_NOTCH_PX / 3;
const PAGE_PX = WHEEL_NOTCH_PX;
// Chromium's legacy wheelDeltaX/Y counts a mouse notch as 120 whatever the
// pixel delta says. That is the only notch macOS gives away: Chrome there
// reports a slow notch as deltaY ≈ 4 px (0.1 tick × 40 px) and an
// accelerated one as a fractional deltaY, while wheelDeltaY stays a
// multiple of 120. Counted in pixels, a Mac mouse would need ~25 notches
// per step. Trackpads and pinches send other values and stay on pixels.
export const WHEEL_DELTA_PER_NOTCH = 120;
// Except one: Chrome derives a trackpad's wheelDelta as −3 × its pixels, so
// every whole multiple of 40 px also reads as whole notches (120 px would be
// three steps instead of 1.2). A pixel delta that is an integer and exactly
// 40 px per notch is that trackpad, and stays on pixels. Mouse notches are
// ~4 px fractions on macOS and 100 px on Windows and Linux, never 40.
const TRACKPAD_PX_PER_NOTCH = 40;
// A pause this long ends a burst: the remainder and the axis lock go.
// Without it, 99 px left over from a trackpad flick would wait forever and
// a 1 px nudge minutes later would finish the step.
export const WHEEL_IDLE_MS = 250;

function unitPx(deltaMode) {
  if (deltaMode === 1) return LINE_PX;
  if (deltaMode === 2) return PAGE_PX;
  return 1;
}

/** A wheel event's deltas in CSS pixels, per axis. */
export function wheelPixels(event) {
  const unit = unitPx(event.deltaMode);
  return { x: (event.deltaX || 0) * unit, y: (event.deltaY || 0) * unit };
}

/**
 * Bursts by the event's own clock (`timeStamp`). An event without one
 * (a synthetic object) never starts a new burst.
 */
function createBurstClock(idleMs) {
  let last = null;
  return {
    isNew(event) {
      const ts = event.timeStamp;
      if (!Number.isFinite(ts)) return false;
      const fresh = last !== null && Math.abs(ts - last) > idleMs;
      last = ts;
      return fresh;
    },
    reset() {
      last = null;
    },
  };
}

/**
 * The axis a wheel burst moves along: the dominant one of its first event,
 * kept until the burst ends. A diagonal trackpad swipe drifts between the
 * axes; locked, it does one thing (tune or pan), not both in turn.
 */
export function createAxisLock({ idleMs = WHEEL_IDLE_MS } = {}) {
  let axis = null;
  const burst = createBurstClock(idleMs);
  return {
    axis(event) {
      if (burst.isNew(event)) axis = null;
      if (axis === null) {
        const px = wheelPixels(event);
        if (px.x === 0 && px.y === 0) return 'y';
        axis = Math.abs(px.x) > Math.abs(px.y) ? 'x' : 'y';
      }
      return axis;
    },
    reset() {
      axis = null;
      burst.reset();
    },
  };
}

/** Whole notches from a wheelDelta, or 0 when it is no mouse notch. */
function wholeNotches(wheelDelta, pixelDelta, deltaMode) {
  if (!Number.isFinite(wheelDelta) || wheelDelta === 0 || wheelDelta % WHEEL_DELTA_PER_NOTCH !== 0) return 0;
  const notches = wheelDelta / WHEEL_DELTA_PER_NOTCH;
  const trackpad = (deltaMode ?? 0) === 0
    && Number.isInteger(pixelDelta)
    && Math.abs(pixelDelta) / Math.abs(notches) === TRACKPAD_PX_PER_NOTCH;
  return trackpad ? 0 : notches;
}

/**
 * Wheel deltas in, whole steps out. Wheel down (a positive delta) is a
 * negative step: down in frequency, narrower, zoomed out. Without Shift the
 * vertical axis counts. Under Shift the burst's dominant axis does:
 * Chromium on Windows and Linux hands Shift+wheel over as deltaX (it swaps
 * the axes for a horizontal scroll), macOS swaps them itself, and a
 * synthetic event may not swap at all. A whole notch (wheelDelta a multiple
 * of 120, unless it is a trackpad's 40 px per notch) is one step, whatever
 * its pixels. Otherwise the pixels add up; a
 * change of direction drops the remainder (half a notch one way never
 * cancels the first half notch the other way), and so does a pause that
 * ends the burst. One accumulator per gesture, so a remainder never leaks
 * from tuning into the bandwidth.
 */
export function createWheelAccumulator({ notchPx = WHEEL_NOTCH_PX, idleMs = WHEEL_IDLE_MS } = {}) {
  let rest = 0;
  const burst = createBurstClock(idleMs);
  const lock = createAxisLock({ idleMs });
  return {
    push(event) {
      if (burst.isNew(event)) rest = 0;
      const axis = event.shiftKey ? lock.axis(event) : 'y';
      const raw = axis === 'x' ? event.deltaX : event.deltaY;
      const notches = wholeNotches(axis === 'x' ? event.wheelDeltaX : event.wheelDeltaY, raw, event.deltaMode);
      if (notches !== 0) {
        // wheelDelta runs the other way round: +120 is a notch up.
        rest = 0;
        return notches;
      }
      const delta = wheelPixels(event)[axis];
      if (!Number.isFinite(delta) || delta === 0) return 0;
      if (rest !== 0 && Math.sign(rest) !== Math.sign(delta)) rest = 0;
      rest += delta;
      const px = Math.trunc(rest / notchPx);
      rest -= px * notchPx;
      return px === 0 ? 0 : -px;
    },
    reset() {
      rest = 0;
      burst.reset();
      lock.reset();
    },
  };
}

/**
 * Zoom the view by `factor` (0.5 = twice as close) around `anchorHz`: the
 * frequency under the pointer keeps its place across the canvas.
 */
export function zoomAround({ centerHz, widthHz }, anchorHz, factor) {
  const nextWidth = widthHz * factor;
  const ratio = widthHz > 0 ? (anchorHz - (centerHz - widthHz / 2)) / widthHz : 0.5;
  const lo = anchorHz - ratio * nextWidth;
  return { centerHz: lo + nextWidth / 2, widthHz: nextWidth };
}

/**
 * The view centre after the spectrum moved `dxPx` across a `widthPx` track.
 * The spectrum follows the pointer (a map's drag): dragging right brings
 * lower frequencies into view.
 */
export function panByPixels({ centerHz, widthHz }, dxPx, widthPx) {
  if (!(widthPx > 0) || !Number.isFinite(dxPx)) return centerHz;
  return centerHz - (dxPx / widthPx) * widthHz;
}

/**
 * The next bandwidth preset of `mode` in `direction` (+1 wider, −1
 * narrower). A custom width snaps to the nearest preset that way; at either
 * end it stays (never a move in the wrong direction).
 */
export function stepBandwidth(mode, currentHz, direction) {
  const options = [...bandwidthForMode(mode).optionsHz].sort((a, b) => a - b);
  if (direction > 0) return options.find(hz => hz > currentHz) ?? currentHz;
  if (direction < 0) return options.findLast(hz => hz < currentHz) ?? currentHz;
  return currentHz;
}

// The passband shift moves the filter of the SSB/AM/CW family only; FM and
// RAW/IQ ignore it (VfoChannel's isFilterMode, src/sdr/vfo/vfo-channel.js).
const NO_PASSBAND_SHIFT = new Set(['nfm', 'wfm', 'raw', 'iq']);
export const PASSBAND_WHEEL_STEP_HZ = 50;

export function passbandShiftApplies(mode) {
  return !NO_PASSBAND_SHIFT.has(mode);
}
