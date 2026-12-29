import { useState } from 'react';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { renderWithIntl } from '../../../../tests/utils/render';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import FreqSpinbutton from './FreqSpinbutton';
import SdrTuning from './SdrTuning';

// The readout is always ten digits, MMMM.kkk.hhh, so its width
// and every digit's place are fixed (100 → 90 MHz reads 0100 → 0090, never
// 100 → 90). Leading zeros stay, marked `data-lead` (drawn fg-subtle); the
// step's decade digit carries `data-step` (a 2 px accent underline); the
// keyboard-active digit is still the step decade by default. Keys, wheel,
// halves and type-ahead are pinned in sdrFreqDigits.test.js and the tuning
// card's tests; here: the shape, and that nothing about the value changed.

function renderField({ freqHz = 145_500_000, stepHz = 12_500 } = {}) {
  const onTune = vi.fn();
  let setStep;
  function Harness() {
    const [hz, setHz] = useState(freqHz);
    const [step, setStepState] = useState(stepHz);
    setStep = setStepState;
    return (
      <FreqSpinbutton
        vfoId="A"
        freqHz={hz}
        stepHz={step}
        mode="NFM"
        onTune={next => { onTune(next); setHz(next); }}
      />
    );
  }
  const view = renderWithIntl(<Harness />);
  const spin = screen.getByRole('spinbutton', { name: 'VFO A frequency' });
  const digits = () => [...spin.querySelectorAll('[data-digit]')];
  const shown = () => digits().map(d => d.textContent).join('');
  const leads = () => digits().filter(d => d.hasAttribute('data-lead')).map(d => Number(d.dataset.digit));
  return { ...view, onTune, spin, digits, shown, leads, setStep: s => act(() => setStep(s)) };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ten digits, always', () => {
  it.each([
    [600_000, '0000600000', [9, 8, 7, 6]],
    [9_500_000, '0009500000', [9, 8, 7]],
    [90_000_000, '0090000000', [9, 8]],
    [145_500_000, '0145500000', [9]],
    [1_090_000_000, '1090000000', []],
    [1_766_000_000, '1766000000', []],
  ])('%i Hz: ten digit spans, two separators, the leading zeros marked', (hz, text, lead) => {
    const { spin, digits, shown, leads } = renderField({ freqHz: hz });
    expect(digits()).toHaveLength(10);
    expect(digits().map(d => Number(d.dataset.digit))).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    expect(shown()).toBe(text);
    expect(spin.querySelectorAll('[data-sep]')).toHaveLength(2);
    expect(leads()).toEqual(lead);
    // Grouped MMMM.kkk.hhh: four MHz digits, then two groups of three.
    expect([...spin.querySelectorAll('[data-group]')].map(g => g.querySelectorAll('[data-digit]').length))
      .toEqual([4, 3, 3]);
  });

  it('100 → 90 MHz keeps every digit in its place: 0100 → 0090', () => {
    const { spin, shown, leads } = renderField({ freqHz: 100_000_000 });
    expect(shown()).toBe('0100000000');
    expect(leads()).toEqual([9]);
    spin.focus();
    // The 10 MHz digit, one down.
    fireEvent.keyDown(spin, { key: 'Home' }); // 1 GHz
    fireEvent.keyDown(spin, { key: 'ArrowRight' }); // 100 MHz
    fireEvent.keyDown(spin, { key: 'ArrowRight' }); // 10 MHz
    fireEvent.keyDown(spin, { key: 'ArrowDown' });
    expect(shown()).toBe('0090000000');
    expect(leads()).toEqual([9, 8]);
  });

  it('the value is unchanged for assistive tech: aria-valuenow and the valuetext', () => {
    const { spin } = renderField({ freqHz: 90_000_000 });
    expect(spin).toHaveAttribute('aria-valuenow', '90000000');
    expect(spin).toHaveAttribute('aria-valuetext', '90.000 MHz, NFM');
  });

  it('Home reaches the 1 GHz digit and says so; the zeros are never announced otherwise', () => {
    const { spin } = renderField();
    spin.focus();
    fireEvent.keyDown(spin, { key: 'Home' });
    expect(document.querySelector('[aria-live="polite"]').textContent).toBe('0, 1 GHz digit');
    expect(spin.querySelector('[data-digit="9"]').className).toMatch(/active/);
  });
});

describe('the step digit', () => {
  it('underlines the step decade and moves with the step: 12.5 kHz → 10 kHz, 100 Hz → 100 Hz', () => {
    const { spin, setStep } = renderField();
    const stepped = () => [...spin.querySelectorAll('[data-step]')].map(d => Number(d.dataset.digit));
    expect(stepped()).toEqual([4]);
    setStep(100);
    expect(stepped()).toEqual([2]);
  });

  it('the keyboard-active digit starts on the step decade', () => {
    const { spin } = renderField();
    expect(spin.querySelector('[data-digit="4"]').className).toMatch(/active/);
    spin.focus();
    fireEvent.keyDown(spin, { key: 'ArrowUp' });
    expect(spin).toHaveAttribute('aria-valuenow', String(145_510_000));
  });

  it('each digit has a top and a bottom half (the click halves, drawn on hover)', () => {
    const { digits, onTune } = renderField();
    const d = digits()[6]; // the 1 kHz digit (index 3)
    expect(d.querySelectorAll('[data-half]')).toHaveLength(2);
    vi.spyOn(d, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40, bottom: 40, left: 0, right: 20, width: 20 });
    fireEvent.click(d.querySelector('[data-half="up"]'), { clientY: 5 });
    expect(onTune).toHaveBeenLastCalledWith(145_501_000);
  });
});

describe('the typed-entry tip next to the unit', () => {
  const saved = JSON.parse(JSON.stringify(sdrService.vfos));
  const savedActive = sdrService.activeVfoId;
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    sdrService.vfos = JSON.parse(JSON.stringify(saved));
    sdrService.activeVfoId = savedActive;
  });

  it('an (i) button after "MHz" names the grammar, and the field is described by it', () => {
    renderWithDevice(<SdrTuning />, { wrapper: SdrProvider });
    const info = screen.getByRole('button', { name: 'About typing a frequency' });
    expect(info).toHaveAttribute('aria-expanded', 'false');
    const spin = screen.getByRole('spinbutton', { name: /frequency$/ });
    const description = spin.getAttribute('aria-describedby');
    expect(description).toBeTruthy();
    const text = document.getElementById(description.split(' ')[0]).textContent;
    for (const example of ['145.5M', '7074k', '1.09G', '162.4/12.5k']) expect(text).toContain(example);
    // The unit comes first, the tip follows it.
    const unit = screen.getByText('MHz');
    expect(unit.compareDocumentPosition(info) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

// A step that would leave the tunable range (below
// MIN_TUNE_HZ, 0 Hz, or above MAX_TUNE_HZ, 1766 MHz) does nothing: the
// service clamps, so a step down on a leading zero used to send the VFO to
// 0 Hz without a word. The digit is announced unchanged instead.
describe('steps that would leave the tunable range do nothing', () => {
  const live = () => document.querySelector('[aria-live="polite"]').textContent;

  it('a lower-half click on a leading zero (the 1 GHz digit at 145.5 MHz) tunes nothing and says the digit', () => {
    const { digits, onTune } = renderField();
    const d = digits()[0]; // data-digit 9, a leading zero
    expect(d).toHaveAttribute('data-lead');
    vi.spyOn(d, 'getBoundingClientRect').mockReturnValue({ top: 0, height: 40, bottom: 40, left: 0, right: 20, width: 20 });
    fireEvent.click(d.querySelector('[data-half="down"]'), { clientY: 35 });
    expect(onTune).not.toHaveBeenCalled();
    expect(live()).toBe('0, 1 GHz digit');
  });

  it('Home → ArrowRight → ArrowDown at 90 MHz (the 100 MHz zero) tunes nothing', () => {
    const { spin, onTune } = renderField({ freqHz: 90_000_000 });
    spin.focus();
    fireEvent.keyDown(spin, { key: 'Home' });
    fireEvent.keyDown(spin, { key: 'ArrowRight' });
    fireEvent.keyDown(spin, { key: 'ArrowDown' });
    expect(onTune).not.toHaveBeenCalled();
    expect(spin).toHaveAttribute('aria-valuenow', '90000000');
    expect(live()).toMatch(/^0, 100 MHz digit/);
  });

  it('ArrowDown on digit 9 at 145.5 MHz, and ArrowUp on it at 1090 MHz, tune nothing', () => {
    const low = renderField();
    low.spin.focus();
    fireEvent.keyDown(low.spin, { key: 'Home' });
    fireEvent.keyDown(low.spin, { key: 'ArrowDown' });
    expect(low.onTune).not.toHaveBeenCalled();
    low.unmount();
    const high = renderField({ freqHz: 1_090_000_000 });
    high.spin.focus();
    fireEvent.keyDown(high.spin, { key: 'Home' });
    fireEvent.keyDown(high.spin, { key: 'ArrowUp' });
    expect(high.onTune).not.toHaveBeenCalled();
    expect(high.spin).toHaveAttribute('aria-valuenow', '1090000000');
  });

  it('a downward wheel notch on the 1 GHz zero tunes nothing', () => {
    const { digits, onTune } = renderField();
    const event = new WheelEvent('wheel', { deltaY: 4.000244140625, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'wheelDeltaY', { value: -120 });
    act(() => digits()[0].dispatchEvent(event));
    expect(event.defaultPrevented).toBe(true);
    expect(onTune).not.toHaveBeenCalled();
  });

  it('a swipe that would go past the range stops at the last step inside it', () => {
    const { digits, onTune } = renderField({ freqHz: 1_500_000_000 });
    const d = digits()[1]; // 100 MHz digit (index 8)
    const touch = { pointerType: 'touch', pointerId: 7, isPrimary: true, clientX: 50 };
    fireEvent.pointerDown(d, { ...touch, clientY: 300 });
    // Up 4 steps: 1.6, 1.7 (inside), 1.8, 1.9 GHz (past 1766 MHz).
    fireEvent.pointerMove(d, { ...touch, clientY: 300 - 4 * 24 });
    fireEvent.pointerUp(d, { ...touch, clientY: 300 - 4 * 24 });
    expect(onTune.mock.calls.every(([hz]) => hz <= 1_766_000_000)).toBe(true);
    // A swipe that only goes out of range tunes nothing.
    onTune.mockClear();
    fireEvent.pointerDown(digits()[0], { ...touch, pointerId: 8, clientY: 300 });
    fireEvent.pointerMove(digits()[0], { ...touch, pointerId: 8, clientY: 250 });
    fireEvent.pointerUp(digits()[0], { ...touch, pointerId: 8, clientY: 250 });
    expect(onTune).not.toHaveBeenCalled();
  });

  it('PageDown below 0 Hz tunes nothing', () => {
    const { spin, onTune } = renderField({ freqHz: 5_000 });
    spin.focus();
    fireEvent.keyDown(spin, { key: 'PageDown' });
    expect(onTune).not.toHaveBeenCalled();
  });
});
