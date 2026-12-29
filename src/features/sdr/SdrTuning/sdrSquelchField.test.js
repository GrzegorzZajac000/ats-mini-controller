/* Contract: the squelch level in whole dB on the VFO bar.
 * The spinbutton shows exactly the stored integer ("−62 dBFS" / "+8 dB
 * SNR"); ↑/↓ and the − / + buttons move 1 dB, PageUp/PageDown 5, Home/End
 * the range ends; a typed number commits on Enter; an invalid entry keeps
 * the value, marks the field invalid and says why (3.3.1); the toggle is
 * aria-pressed; Auto measures and says what it set, and where it cannot it
 * stays focusable, aria-disabled, with its reason. The
 * S-meter draws the threshold and the noise floor and says Open / Closed
 * in words, changing only on a transition (a 10 Hz stream with no
 * transition changes nothing but the bar). */
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { dbfsToMeterFill } from '@/sdr/tuning';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider, useSdr } from '../SdrProvider/SdrProvider';
import SignalMeter, { squelchWord } from './SignalMeter';
import SquelchField, { parseSquelchEntry } from './SquelchField';

// The field as the bar mounts it: the active VFO from the session.
function ActiveField({ layout }) {
  const { activeVfo } = useSdr();
  return <SquelchField vfo={activeVfo} layout={layout} />;
}
const renderField = (layout = 'card') => renderWithDevice(<ActiveField layout={layout} />, { wrapper: SdrProvider });
const spin = () => screen.getByRole('spinbutton', { name: 'Squelch' });
const vfoA = () => sdrService.vfos.find(v => v.id === 'A');

describe('the squelch field', () => {
  const saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    status: sdrService.status,
  };
  beforeEach(() => {
    sdrService.activeVfoId = 'A';
    sdrService.setVfoSquelchOpenOn('A', 'level');
    sdrService.setVfoSquelchDb('A', -62);
    sdrService.setVfoSquelchEnabled('A', false);
  });
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    vi.restoreAllMocks();
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.status = saved.status;
  });

  it('shows the stored integer: the readout, aria-valuenow and the text agree', () => {
    renderField();
    expect(spin()).toHaveValue('−62 dBFS');
    expect(spin()).toHaveAttribute('aria-valuenow', '-62');
    expect(spin()).toHaveAttribute('aria-valuetext', '−62 dBFS');
    expect(spin()).toHaveAttribute('aria-valuemin', '-120');
    expect(spin()).toHaveAttribute('aria-valuemax', '0');
  });

  it('+ and ↑ add 1 dB, − and ↓ take 1, PageUp/PageDown 5, Home −120, End 0', () => {
    renderField();
    fireEvent.click(screen.getByRole('button', { name: 'Squelch 1 dB higher' }));
    expect(vfoA().squelchDbfs).toBe(-61);
    expect(spin()).toHaveValue('−61 dBFS');
    fireEvent.keyDown(spin(), { key: 'ArrowUp' });
    expect(vfoA().squelchDbfs).toBe(-60);
    fireEvent.click(screen.getByRole('button', { name: 'Squelch 1 dB lower' }));
    fireEvent.keyDown(spin(), { key: 'ArrowDown' });
    expect(vfoA().squelchDbfs).toBe(-62);
    fireEvent.keyDown(spin(), { key: 'PageUp' });
    expect(vfoA().squelchDbfs).toBe(-57);
    fireEvent.keyDown(spin(), { key: 'PageDown' });
    fireEvent.keyDown(spin(), { key: 'PageDown' });
    expect(vfoA().squelchDbfs).toBe(-67);
    fireEvent.keyDown(spin(), { key: 'Home' });
    expect(spin()).toHaveAttribute('aria-valuenow', '-120');
    // At the floor − says so and does nothing (focusable, aria-disabled).
    const lower = screen.getByRole('button', { name: 'Squelch 1 dB lower' });
    expect(lower).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(lower);
    expect(vfoA().squelchDbfs).toBe(-120);
    fireEvent.keyDown(spin(), { key: 'End' });
    expect(spin()).toHaveAttribute('aria-valuenow', '0');
    expect(spin()).toHaveValue('0 dBFS');
    expect(screen.getByRole('button', { name: 'Squelch 1 dB higher' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('two presses never show the same number', () => {
    renderField();
    const seen = new Set();
    for (let i = 0; i < 20; i++) {
      fireEvent.keyDown(spin(), { key: 'ArrowDown' });
      seen.add(spin().value);
    }
    expect(seen.size).toBe(20);
  });

  it('typing "−70" and Enter sets −70 dBFS', () => {
    const set = vi.spyOn(sdrService, 'setVfoSquelchDb');
    renderField();
    fireEvent.focus(spin());
    fireEvent.change(spin(), { target: { value: '−70' } });
    fireEvent.keyDown(spin(), { key: 'Enter' });
    expect(set).toHaveBeenCalledWith('A', -70);
    expect(spin()).toHaveValue('−70 dBFS');
    expect(spin()).not.toHaveAttribute('aria-invalid');
    // A plain hyphen and a unit read the same.
    fireEvent.change(spin(), { target: { value: '-55 dBFS' } });
    fireEvent.keyDown(spin(), { key: 'Enter' });
    expect(set).toHaveBeenLastCalledWith('A', -55);
  });

  it('an invalid entry keeps the value, is marked invalid and says why; Escape drops it', () => {
    const set = vi.spyOn(sdrService, 'setVfoSquelchDb');
    renderField();
    for (const text of ['-130', 'loud', '-6.5', '12']) {
      fireEvent.change(spin(), { target: { value: text } });
      fireEvent.keyDown(spin(), { key: 'Enter' });
      expect(set, text).not.toHaveBeenCalled();
      expect(spin(), text).toHaveAttribute('aria-invalid', 'true');
      expect(spin(), text).toHaveAttribute('aria-valuenow', '-62');
      const reason = document.getElementById(spin().getAttribute('aria-describedby'));
      expect(reason, text).toHaveTextContent('Type a whole number from −120 to 0.');
      expect(reason).toBeVisible();
    }
    fireEvent.keyDown(spin(), { key: 'Escape' });
    expect(spin()).toHaveValue('−62 dBFS');
    expect(spin()).not.toHaveAttribute('aria-invalid');
    expect(document.querySelector('[data-sdr-squelch-error]')).toBeNull();
  });

  it('the toggle switches the squelch, aria-pressed', () => {
    renderField();
    const toggle = screen.getByRole('button', { name: 'SQL: squelch on' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveTextContent('SQL');
    fireEvent.click(toggle);
    expect(vfoA().squelchEnabled).toBe(true);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(toggle);
    expect(vfoA().squelchEnabled).toBe(false);
  });

  it('a toggle the service refuses is one polite toast, not an unhandled throw', () => {
    vi.spyOn(sdrService, 'setVfoSquelchEnabled').mockImplementation(() => { throw new Error('refused'); });
    const { control } = renderField();
    fireEvent.click(screen.getByRole('button', { name: 'SQL: squelch on' }));
    fireEvent.click(screen.getByRole('button', { name: 'SQL: squelch on' }));
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).toHaveBeenCalledWith('VFO A could not take that squelch level.', 'warning', expect.any(Number), null, { live: 'polite' });
  });

  it('Auto calls autoSquelch and says what it set', () => {
    vi.spyOn(sdrService, 'autoSquelchRefusal').mockReturnValue(null);
    const auto = vi.spyOn(sdrService, 'autoSquelch').mockImplementation(id => {
      sdrService.setVfoSquelchDb(id, -78);
      sdrService.setVfoSquelchEnabled(id, true);
      return true;
    });
    const { control } = renderField();
    const button = screen.getByRole('button', { name: 'Auto' });
    expect(button).not.toHaveAttribute('aria-disabled');
    fireEvent.click(button);
    expect(auto).toHaveBeenCalledTimes(1);
    expect(auto).toHaveBeenCalledWith('A');
    expect(spin()).toHaveValue('−78 dBFS');
    expect(control.toast.showToast).toHaveBeenCalledTimes(1);
    expect(control.toast.showToast).toHaveBeenCalledWith('Squelch set to −78 dBFS', 'info', 6000, null, { live: 'polite' });
    expect(screen.getByRole('button', { name: 'SQL: squelch on' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('SNR mode shows "+8 dB SNR" and writes the SNR margin', () => {
    sdrService.setVfoSquelchOpenOn('A', 'snr');
    sdrService.setVfoSquelchSnrDb('A', 8);
    const setSnr = vi.spyOn(sdrService, 'setVfoSquelchSnrDb');
    const setDb = vi.spyOn(sdrService, 'setVfoSquelchDb');
    renderField();
    expect(spin()).toHaveValue('+8 dB SNR');
    expect(spin()).toHaveAttribute('aria-valuemin', '0');
    expect(spin()).toHaveAttribute('aria-valuemax', '40');
    fireEvent.keyDown(spin(), { key: 'ArrowUp' });
    expect(setSnr).toHaveBeenCalledWith('A', 9);
    expect(spin()).toHaveValue('+9 dB SNR');
    fireEvent.change(spin(), { target: { value: '12' } });
    fireEvent.keyDown(spin(), { key: 'Enter' });
    expect(setSnr).toHaveBeenLastCalledWith('A', 12);
    expect(setDb).not.toHaveBeenCalled();
    fireEvent.change(spin(), { target: { value: '-3' } });
    fireEvent.keyDown(spin(), { key: 'Enter' });
    expect(document.getElementById(spin().getAttribute('aria-describedby'))).toHaveTextContent('Type a whole number from 0 to 40.');
  });

  it('outside the capture Auto stays focusable, aria-disabled, its reason the description; a press says it', () => {
    vi.spyOn(sdrService, 'autoSquelchRefusal').mockReturnValue('outside');
    const auto = vi.spyOn(sdrService, 'autoSquelch');
    const { control } = renderField();
    const button = screen.getByRole('button', { name: 'Auto' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    const why = 'VFO A is outside the capture: re-centre on it to measure the noise floor.';
    expect(button).toHaveAccessibleDescription(why);
    button.focus();
    fireEvent.click(button);
    expect(auto).not.toHaveBeenCalled();
    expect(button).toHaveFocus();
    expect(control.toast.showToast).toHaveBeenCalledWith(why, 'info', expect.any(Number), null, { live: 'polite' });
  });

  it('idle, Auto says a receiver must be connected', () => {
    sdrService.status = SDR_STATUS.IDLE;
    renderField();
    expect(screen.getByRole('button', { name: 'Auto' })).toHaveAccessibleDescription('Connect a receiver to measure the noise floor.');
  });

  it('the phone layout is the same field in one row', () => {
    renderField('split');
    const group = screen.getByRole('group', { name: 'Squelch' });
    expect(within(group).getByRole('button', { name: 'SQL: squelch on' })).toBeInTheDocument();
    expect(within(group).getByRole('spinbutton', { name: 'Squelch' })).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Auto' })).toBeInTheDocument();
  });

  it('parses the typed grammar', () => {
    expect(parseSquelchEntry('−70')).toBe(-70);
    expect(parseSquelchEntry(' -70 dBFS ')).toBe(-70);
    expect(parseSquelchEntry('+8 dB SNR')).toBe(8);
    expect(parseSquelchEntry('8')).toBe(8);
    expect(parseSquelchEntry('-6.5')).toBeNull();
    expect(parseSquelchEntry('')).toBeNull();
    expect(parseSquelchEntry('abc')).toBeNull();
  });
});

describe('the S-meter: threshold, noise floor, Open / Closed in words', () => {
  const saved = {
    vfos: JSON.parse(JSON.stringify(sdrService.vfos)),
    active: sdrService.activeVfoId,
    status: sdrService.status,
  };
  beforeEach(() => {
    sdrService.activeVfoId = 'A';
    sdrService.status = SDR_STATUS.RUNNING;
    sdrService.setVfoSquelchOpenOn('A', 'level');
    sdrService.setVfoSquelchDb('A', -62);
    sdrService.setVfoSquelchEnabled('A', true);
  });
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    vi.restoreAllMocks();
    sdrService.vfos = JSON.parse(JSON.stringify(saved.vfos));
    sdrService.activeVfoId = saved.active;
    sdrService.status = saved.status;
  });
  const renderMeter = () => renderWithDevice(<SignalMeter vfoId="A" />, { wrapper: SdrProvider });
  const level = (over = {}) => ({ A: { dbfs: -70, open: true, floor: -95, stereo: false, outside: false, ...over } });
  const word = () => document.querySelector('[data-sdr-squelch-word]');

  it('draws the threshold at the field\'s value and the noise floor tick', () => {
    // Compared as numbers: jsdom 31 serialises percentages rounded
    // ("57.0175%"), earlier versions kept every digit.
    const markLeft = selector => {
      const { left } = document.querySelector(selector).style;
      expect(left).toMatch(/%$/);
      return parseFloat(left);
    };
    renderMeter();
    act(() => eventBus.emit('sdrLevels', level()));
    expect(markLeft('[data-sdr-sql-mark]')).toBeCloseTo(dbfsToMeterFill(-62) * 100, 3);
    expect(markLeft('[data-sdr-noise-mark]')).toBeCloseTo(dbfsToMeterFill(-95) * 100, 3);
    // The field moves the marker.
    act(() => sdrService.setVfoSquelchDb('A', -80));
    expect(markLeft('[data-sdr-sql-mark]')).toBeCloseTo(dbfsToMeterFill(-80) * 100, 3);
    // SNR: the floor plus the margin.
    act(() => {
      sdrService.setVfoSquelchOpenOn('A', 'snr');
      sdrService.setVfoSquelchSnrDb('A', 10);
    });
    expect(markLeft('[data-sdr-sql-mark]')).toBeCloseTo(dbfsToMeterFill(-85) * 100, 3);
    // Off: no threshold to draw.
    act(() => sdrService.setVfoSquelchEnabled('A', false));
    expect(document.querySelector('[data-sdr-sql-mark]')).toBeNull();
  });

  it('says Open and Closed in words, outside the role="meter" so it is read as text', () => {
    renderMeter();
    act(() => eventBus.emit('sdrLevels', level({ open: true })));
    expect(word()).toHaveTextContent('Open');
    expect(screen.getByRole('meter', { name: 'Signal' })).not.toContainElement(word());
    act(() => eventBus.emit('sdrLevels', level({ open: false })));
    expect(word()).toHaveTextContent('Closed');
    act(() => sdrService.setVfoSquelchEnabled('A', false));
    expect(word()).toHaveTextContent('Squelch off');
    act(() => eventBus.emit('sdrLevels', level({ outside: true, open: false })));
    expect(word()).toHaveTextContent('Not captured');
  });

  it('streaming with no level entry yet says Closed, not Open', () => {
    renderMeter();
    act(() => eventBus.emit('sdrLevels', {}));
    expect(word()).toHaveTextContent('Closed');
    expect(squelchWord({ streaming: true, scanState: null, level: undefined, enabled: true })).toBe('closed');
  });

  it('the reading is short and whole ("−70 · SNR 25"; the units are in the meter\'s valuetext), never cut', () => {
    renderMeter();
    act(() => eventBus.emit('sdrLevels', level({ dbfs: -70, floor: -95 })));
    const reading = document.querySelector('[data-sdr-meter-reading]');
    expect(reading).toHaveTextContent(/^−70 · SNR 25$/);
    expect(screen.getByRole('meter', { name: 'Signal' }).getAttribute('aria-valuetext')).toMatch(/−?70 dBFS/);
    // Each slot keeps the room of its widest text, so a tick or a state
    // change never moves the others or wraps the row.
    expect(document.querySelectorAll('[data-sdr-meter-reserve]').length).toBeGreaterThanOrEqual(3);
  });

  it('a 10 Hz stream with no transition changes nothing but the bar and its numbers', () => {
    renderMeter();
    act(() => eventBus.emit('sdrLevels', level()));
    const records = [];
    const observer = new MutationObserver(list => records.push(...list));
    observer.observe(word(), { subtree: true, childList: true, characterData: true, attributes: true });
    const meter = screen.getByRole('meter', { name: 'Signal' });
    const nameBefore = meter.getAttribute('aria-label');
    for (let tick = 0; tick < 50; tick++) {
      act(() => eventBus.emit('sdrLevels', level({ dbfs: -70 + (tick % 9), floor: -95 - (tick % 2) })));
    }
    observer.takeRecords().forEach(r => records.push(r));
    expect(records).toEqual([]);
    expect(meter.getAttribute('aria-label')).toBe(nameBefore);
    // The transition does change it, once.
    act(() => eventBus.emit('sdrLevels', level({ open: false })));
    observer.takeRecords().forEach(r => records.push(r));
    observer.disconnect();
    expect(records.length).toBeGreaterThan(0);
    expect(word()).toHaveTextContent('Closed');
  });
});
