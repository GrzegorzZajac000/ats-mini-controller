import { useState } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithIntl } from '../../../../tests/utils/render';
import FreqSpinbutton from './FreqSpinbutton';

// The digit wheel counts notches with the spectrum's
// accumulator (a Mac notch is ~4 px with wheelDeltaY 120; a trackpad burst
// moves a digit per 100 px, not per event), and a vertical touch swipe on a
// digit changes that digit, one step per 24 px (DIGIT_SWIPE_PX). The field
// is rendered alone with a stateful parent, as VfoBar drives it: `onTune`
// moves the frequency the field shows.

const START = 145_500_000;

function renderField({ freqHz = START } = {}) {
  const onTune = vi.fn();
  function Harness() {
    const [hz, setHz] = useState(freqHz);
    return (
      <FreqSpinbutton
        vfoId="A"
        freqHz={hz}
        stepHz={12_500}
        mode="NFM"
        onTune={next => { onTune(next); setHz(next); }}
      />
    );
  }
  const view = renderWithIntl(<Harness />);
  const spin = screen.getByRole('spinbutton', { name: 'VFO A frequency' });
  const digit = index => spin.querySelector(`[data-digit="${index}"]`);
  const live = () => document.querySelector('[aria-live="polite"]').textContent;
  return { ...view, onTune, spin, digit, live };
}

/** A wheel event as Chromium makes it: wheelDeltaY is not in jsdom's WheelEvent. */
function wheel(target, deltaY, wheelDeltaY) {
  const event = new WheelEvent('wheel', { deltaY, bubbles: true, cancelable: true });
  if (wheelDeltaY !== undefined) Object.defineProperty(event, 'wheelDeltaY', { value: wheelDeltaY });
  act(() => target.dispatchEvent(event));
  return event.defaultPrevented;
}

const touch = { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: 50 };
const mouse = { pointerType: 'mouse', pointerId: 1, isPrimary: true, clientX: 50, button: 0 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the digit wheel', () => {
  it('a Mac mouse burst moves the hovered digit once per notch', () => {
    const { onTune, digit } = renderField();
    const d = digit(3); // 1 kHz
    expect(wheel(d, 4.000244140625, -120)).toBe(true); // prevented: the page does not scroll
    wheel(d, 4.000244140625, -120);
    wheel(d, -4.000244140625, 120);
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START - 1_000, START - 2_000, START - 1_000]);
  });

  it('an accelerated Mac notch (wheelDeltaY ±240) is two steps in one tune', () => {
    const { onTune, digit } = renderField();
    const d = digit(3);
    wheel(d, -9.5, 240);
    wheel(d, 9.5, -240);
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START + 2_000, START]);
  });

  it('a trackpad burst of 30 × 4 px moves it by whole 100 px notches only', () => {
    const { onTune, digit } = renderField();
    const d = digit(3);
    // Chrome derives a trackpad's wheelDeltaY as −3 × its pixels: no notch.
    for (let i = 0; i < 30; i++) wheel(d, 4, -12);
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START - 1_000]); // 120 px: one notch, 20 px kept
    for (let i = 0; i < 20; i++) wheel(d, 4, -12);
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START - 1_000, START - 2_000]); // 20 + 80 = 100 px
  });

  it('starts over on another digit: a half notch left on one never finishes on the next', () => {
    const { onTune, digit } = renderField();
    for (let i = 0; i < 15; i++) wheel(digit(3), 4, -12); // 60 px on the 1 kHz digit
    for (let i = 0; i < 15; i++) wheel(digit(4), 4, -12); // 60 px on the 10 kHz digit
    expect(onTune).not.toHaveBeenCalled();
    for (let i = 0; i < 10; i++) wheel(digit(4), 4, -12); // 100 px on it now
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START - 10_000]);
  });

  it('a sideways wheel over the digits tunes nothing', () => {
    const { onTune, digit } = renderField();
    const event = new WheelEvent('wheel', { deltaX: 100, deltaY: 0, bubbles: true, cancelable: true });
    act(() => digit(3).dispatchEvent(event));
    expect(onTune).not.toHaveBeenCalled();
  });

  it('announces the digit it moved, with its new value', () => {
    const { digit, live } = renderField();
    wheel(digit(3), -4.000244140625, 120);
    expect(live()).toBe('1, 1 kHz digit');
  });
});

describe('the digit swipe', () => {
  it('a touch swipe 50 px up on the 1 kHz digit tunes +2 kHz in two calls, announced once at the end', () => {
    const { onTune, digit, live } = renderField();
    const d = digit(3);
    const said = [];
    const note = () => { if (said.at(-1) !== live()) said.push(live()); };
    fireEvent.pointerDown(d, { ...touch, clientY: 200 });
    note();
    for (const y of [190, 176, 163, 150]) {
      fireEvent.pointerMove(d, { ...touch, clientY: y });
      note();
    }
    expect(said).toEqual(['']); // nothing said while the finger moves
    fireEvent.pointerUp(d, { ...touch, clientY: 150 });
    note();
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START + 1_000, START + 2_000]);
    expect(said).toEqual(['', '2, 1 kHz digit']);
    // The swipe made the digit the active one, as a tap would.
    expect(d.className).toMatch(/active/);
  });

  it('down is minus, and the click a browser may send after the swipe adds nothing', () => {
    const { onTune, digit } = renderField();
    const d = digit(4); // 10 kHz
    vi.spyOn(d, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 40, bottom: 140, left: 40, right: 60, width: 20 });
    fireEvent.pointerDown(d, { ...touch, clientY: 100 });
    fireEvent.pointerMove(d, { ...touch, clientY: 125 });
    fireEvent.pointerUp(d, { ...touch, clientY: 125 });
    fireEvent.click(d, { clientY: 110 });
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START - 10_000]);
  });

  it('a step the throttle held back lands once the 40 ms are up, with the finger still', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { onTune, digit } = renderField();
    const d = digit(3);
    fireEvent.pointerDown(d, { ...touch, clientY: 200 });
    fireEvent.pointerMove(d, { ...touch, clientY: 176 }); // one step, applied
    act(() => vi.advanceTimersByTime(10));
    fireEvent.pointerMove(d, { ...touch, clientY: 150 }); // two steps, 10 ms later: held
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START + 1_000]);
    act(() => vi.advanceTimersByTime(29));
    expect(onTune).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(1)); // 40 ms after the first step; no move since
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START + 1_000, START + 2_000]);
    fireEvent.pointerUp(d, { ...touch, clientY: 150 });
    act(() => vi.advanceTimersByTime(100));
    expect(onTune).toHaveBeenCalledTimes(2); // the lift has nothing left to apply
  });

  it('a cancel drops a held step: the steps already applied stay, no more come', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { onTune, digit, live } = renderField();
    const d = digit(3);
    fireEvent.pointerDown(d, { ...touch, clientY: 200 });
    fireEvent.pointerMove(d, { ...touch, clientY: 176 });
    act(() => vi.advanceTimersByTime(10));
    fireEvent.pointerMove(d, { ...touch, clientY: 150 }); // held
    fireEvent.pointerCancel(d, { ...touch, clientY: 150 });
    act(() => vi.advanceTimersByTime(100));
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START + 1_000]);
    expect(live()).toBe('1, 1 kHz digit');
  });

  it('a long press on a digit does nothing: the touch contextmenu zeroes no digit', () => {
    const { onTune, digit } = renderField({ freqHz: 145_678_900 });
    const d = digit(4);
    fireEvent.pointerDown(d, { ...touch, clientY: 110 });
    expect(fireEvent.contextMenu(d)).toBe(false); // prevented: no browser menu either
    fireEvent.pointerUp(d, { ...touch, clientY: 110 });
    expect(onTune).not.toHaveBeenCalled();
  });

  it('a mouse right-click still keeps the digit and zeroes the ones below it', () => {
    const { onTune, digit } = renderField({ freqHz: 145_678_900 });
    const d = digit(4);
    fireEvent.pointerDown(d, { ...touch, clientY: 110 });
    fireEvent.pointerUp(d, { ...touch, clientY: 110 });
    fireEvent.pointerDown(d, { ...mouse, button: 2, clientY: 110 });
    expect(fireEvent.contextMenu(d)).toBe(false);
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([145_670_000]);
  });

  it('a mostly sideways finger tunes nothing', () => {
    const { onTune, digit } = renderField();
    const d = digit(3);
    fireEvent.pointerDown(d, { ...touch, clientX: 50, clientY: 200 });
    fireEvent.pointerMove(d, { ...touch, clientX: 80, clientY: 195 });
    fireEvent.pointerMove(d, { ...touch, clientX: 120, clientY: 150 });
    fireEvent.pointerUp(d, { ...touch, clientX: 120, clientY: 150 });
    expect(onTune).not.toHaveBeenCalled();
  });

  it('a cancelled touch keeps what it tuned and announces it, with no step after it', () => {
    const { onTune, digit, live } = renderField();
    const d = digit(3);
    fireEvent.pointerDown(d, { ...touch, clientY: 200 });
    fireEvent.pointerMove(d, { ...touch, clientY: 176 });
    fireEvent.pointerCancel(d, { ...touch, clientY: 150 });
    fireEvent.pointerMove(d, { ...touch, clientY: 100 });
    fireEvent.pointerUp(d, { ...touch, clientY: 100 });
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START + 1_000]);
    expect(live()).toBe('1, 1 kHz digit');
  });

  it('a mouse drag on a digit does nothing new', () => {
    const { onTune, digit, live } = renderField();
    const d = digit(3);
    fireEvent.pointerDown(d, { ...mouse, clientY: 200 });
    fireEvent.pointerMove(d, { ...mouse, clientY: 150 });
    fireEvent.pointerMove(d, { ...mouse, clientY: 100 });
    fireEvent.pointerUp(d, { ...mouse, clientY: 100 });
    expect(onTune).not.toHaveBeenCalled();
    expect(live()).toBe('');
  });

  it("a tap on the digit's upper half still adds one, the lower half takes one", () => {
    const { onTune, digit } = renderField();
    const d = digit(3);
    vi.spyOn(d, 'getBoundingClientRect').mockReturnValue({ top: 100, height: 40, bottom: 140, left: 40, right: 60, width: 20 });
    fireEvent.pointerDown(d, { ...touch, clientY: 110 });
    fireEvent.pointerMove(d, { ...touch, clientY: 112 });
    fireEvent.pointerUp(d, { ...touch, clientY: 112 });
    fireEvent.click(d, { clientY: 112 });
    fireEvent.pointerDown(d, { ...touch, clientY: 130 });
    fireEvent.pointerUp(d, { ...touch, clientY: 130 });
    fireEvent.click(d, { clientY: 130 });
    expect(onTune.mock.calls.map(([hz]) => hz)).toEqual([START + 1_000, START]);
  });
});
