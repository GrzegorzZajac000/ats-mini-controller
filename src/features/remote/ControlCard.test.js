import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import { alerts, listeningSnapshot, stubSession } from '../../../tests/utils/guestSession';
import ControlCard from './ControlCard';

const mine = { lease: { holder: 'me00000001', number: null } };

describe('Control', () => {
  it('tunes with the typed frequency, its unit and the mode the guest picked', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<ControlCard snapshot={listeningSnapshot(mine)} session={session} />);
    expect(screen.getByText('You are controlling')).toBeInTheDocument();
    const field = screen.getByLabelText('Frequency');
    await user.type(field, '9420{Enter}');
    expect(session.tune).toHaveBeenLastCalledWith(9420000, undefined);
    await user.click(screen.getByRole('radio', { name: 'USB' }));
    await user.click(screen.getByRole('radio', { name: 'MHz' }));
    await user.clear(field);
    await user.type(field, '7.074');
    await user.click(screen.getByRole('button', { name: 'Tune' }));
    expect(session.tune).toHaveBeenLastCalledWith(7074000, 'USB');
  });

  it('keeps the tab order equal to the visual order: frequency, unit, mode, Tune', async () => {
    const { user } = renderWithIntl(<ControlCard snapshot={listeningSnapshot(mine)} session={stubSession()} />);
    await user.click(screen.getByLabelText('Frequency'));
    for (const check of [
      () => screen.getByRole('radio', { name: 'kHz' }),
      () => screen.getByRole('radio', { name: 'AM' }),
      () => screen.getByRole('button', { name: 'Tune' }),
    ]) {
      await user.tab();
      expect(document.activeElement).toBe(check());
    }
  });

  it('refuses a frequency it cannot read next to the field, sending nothing', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<ControlCard snapshot={listeningSnapshot(mine)} session={session} />);
    await user.click(screen.getByRole('button', { name: 'Tune' }));
    expect(alerts()).toContain('Enter a frequency');
    expect(screen.getByLabelText('Frequency')).toHaveAttribute('aria-invalid', 'true');
    expect(session.tune).not.toHaveBeenCalled();
  });

  it('offers only the commands in the host’s session, as quiet steppers', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<ControlCard snapshot={listeningSnapshot()} session={session} />);
    await user.click(screen.getByRole('button', { name: 'Next band' }));
    await user.click(screen.getByRole('button', { name: 'One step up' }));
    await user.click(screen.getByRole('button', { name: 'Previous step' }));
    expect(session.command.mock.calls).toEqual([['nextBand'], ['right'], ['previousStep']]);
    expect(screen.queryByRole('group', { name: 'AGC' })).toBe(null);
    expect(screen.queryByRole('group', { name: 'Bandwidth' })).toBe(null);
    expect(screen.getByRole('group', { name: 'Fine tune' })).toHaveTextContent('9580 kHz');
    expect(document.querySelector('output, [aria-live]')).toBe(null);
  });

  it('while another guest controls: aria-disabled with the reason, nothing sent', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<ControlCard snapshot={listeningSnapshot({ lease: { holder: 'other00001', number: 2 } })} session={session} />);
    expect(screen.getByText('Guest 2 is controlling')).toBeInTheDocument();
    const tune = screen.getByRole('button', { name: 'Tune' });
    expect(tune).toHaveAttribute('aria-disabled', 'true');
    expect(tune).toHaveAccessibleDescription(/Guest 2 is tuning right now/);
    expect(screen.getByRole('button', { name: 'Next band' })).toHaveAccessibleDescription(/Guest 2 is tuning right now/);
    await user.click(tune);
    await user.click(screen.getByRole('button', { name: 'Next band' }));
    expect(session.tune).not.toHaveBeenCalled();
    expect(session.command).not.toHaveBeenCalled();
  });

  it('while another guest controls, the unit switch and the mode control are aria-disabled, not disabled: focusable, with the reason, ignoring a change', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<ControlCard snapshot={listeningSnapshot({ lease: { holder: 'other00001', number: 2 } })} session={session} />);
    const mhz = screen.getByRole('radio', { name: 'MHz' });
    const usb = screen.getByRole('radio', { name: 'USB' });
    for (const radio of [mhz, usb]) {
      expect(radio).toHaveAttribute('aria-disabled', 'true');
      expect(radio).not.toBeDisabled();
      expect(radio).not.toHaveAttribute('aria-describedby'); // the reason sits on the group only
      expect(radio.closest('[role="radiogroup"]')).toHaveAccessibleDescription(/Guest 2 is tuning right now/);
    }
    expect(screen.getByRole('radiogroup', { name: 'Mode for Tune' })).toBeInTheDocument();
    const kHz = screen.getByRole('radio', { name: 'kHz' });
    const am = screen.getByRole('radio', { name: 'AM' });
    kHz.focus();
    expect(kHz).toHaveFocus();
    await user.click(mhz);
    await user.click(usb);
    await user.keyboard('{ArrowRight}');
    expect(kHz).toHaveAttribute('aria-checked', 'true');
    expect(am).toHaveAttribute('aria-checked', 'true');
    expect(mhz).toHaveAttribute('aria-checked', 'false');
    expect(usb).toHaveAttribute('aria-checked', 'false');
  });

  it('names the controlling guest only when the host says who it is', () => {
    renderWithIntl(<ControlCard snapshot={listeningSnapshot({ lease: { holder: 'other00001', number: null } })} session={stubSession()} />);
    expect(screen.getByText('Another guest is controlling')).toBeInTheDocument();
  });

  it('writes a refusal next to the group that caused it', () => {
    renderWithIntl(<ControlCard snapshot={listeningSnapshot({}, { refusal: { seq: 1, group: 'steps', key: 'lease', number: 3 } })} session={stubSession()} />);
    const texts = screen.getAllByRole('status').map(r => r.textContent);
    expect(texts).toEqual(['', 'Guest 3 is controlling the radio right now.']);
  });
});
