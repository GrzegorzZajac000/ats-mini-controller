import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithIntl } from '../../../tests/utils/render';
import { SLOTS, listeningSnapshot, stubSession } from '../../../tests/utils/guestSession';
import GuestDisplay from './GuestDisplay';
import ListenCard from './ListenCard';
import MemoryCard from './MemoryCard';
import { refusalKey } from '@/bridge/guest/intents';
import en from '@/i18n/messages/en/RemoteGuest.json';
import refusalText from './refusalText';
import { clockText, frequencyLabel, parseFrequency, secondsLeft } from './guestFormat';

describe('guest formatting', () => {
  it('reads a typed frequency in kHz or MHz, refusing junk and anything outside 1 kHz – 300 MHz', () => {
    expect(parseFrequency('9580', 'kHz')).toBe(9580000);
    expect(parseFrequency(' 9,58 ', 'MHz')).toBe(9580000);
    expect(parseFrequency('7.074', 'MHz')).toBe(7074000);
    expect(parseFrequency('1', 'kHz')).toBe(1000);
    for (const junk of ['', 'abc', '-5', '0', '0.5', '1e3', '9.5.8', '300001']) expect(parseFrequency(junk, 'kHz')).toBe(null);
  });

  it('formats like the controller and counts down in whole seconds', () => {
    expect(frequencyLabel(9580000, 'AM')).toBe('9580 kHz');
    expect(frequencyLabel(100000000, 'FM')).toBe('100.00 MHz');
    expect(frequencyLabel(null, 'AM')).toBe('—');
    expect(secondsLeft(9001, 1000)).toBe(9);
    expect(secondsLeft(500, 1000)).toBe(0);
    expect(clockText(117000)).toBe('1:57');
    expect(clockText(-5)).toBe('0:00');
  });
});

describe('the display', () => {
  it('shows the frequency as text and the meters with text values, never as live regions', () => {
    renderWithIntl(<GuestDisplay state={listeningSnapshot().listener.state} />);
    expect(screen.getByText('9580')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'Signal strength' })).toHaveAttribute('aria-valuetext', '42 dBµV');
    expect(screen.getByRole('meter', { name: 'Signal-to-noise ratio' })).toHaveAttribute('aria-valuetext', '18 dB');
    expect(screen.getByText('4.0k')).toBeInTheDocument();
    expect(document.querySelector('[aria-live]')).toBe(null);
  });

  it('tells the digits their length, so only long values shrink (--chars)', () => {
    const state = listeningSnapshot().listener.state;
    const { rerender } = renderWithIntl(<GuestDisplay state={state} />);
    expect(screen.getByText('9580').style.getPropertyValue('--chars')).toBe('4');
    rerender(<GuestDisplay state={{ ...state, frequencyHz: 27_180_200, mode: 'USB' }} />);
    expect(screen.getByText('27180.200').style.getPropertyValue('--chars')).toBe('9');
  });

  it('waits for the first frame', () => {
    renderWithIntl(<GuestDisplay state={null} />);
    expect(screen.getByText('Waiting for the radio…')).toBeInTheDocument();
    expect(screen.queryByRole('meter')).toBe(null);
  });
});

describe('Listen', () => {
  it('pauses and plays, sets the local volume, keeps the screen on where it can', async () => {
    const session = stubSession();
    const snap = listeningSnapshot({}, { wakeLockSupported: true });
    const { user, rerender } = renderWithIntl(<ListenCard snapshot={snap} session={session} />);
    await user.click(screen.getByRole('button', { name: 'Pause' }));
    expect(session.pause).toHaveBeenCalled();
    const volume = screen.getByRole('slider', { name: 'Volume' });
    expect(volume).toHaveAttribute('aria-valuetext', '100%');
    await user.click(screen.getByRole('button', { name: 'Decrease Volume' }));
    expect(session.setVolume).toHaveBeenCalledWith(0.95);
    await user.click(screen.getByRole('switch', { name: 'Keep screen on' }));
    expect(session.setKeepScreenOn).toHaveBeenCalledWith(true);
    // On only once the session reports the lock held (granted, not just asked for).
    expect(screen.getByRole('switch', { name: 'Keep screen on' })).not.toBeChecked();
    rerender(<ListenCard snapshot={{ ...snap, playback: { ...snap.playback, playing: false } }} session={session} />);
    await user.click(screen.getByRole('button', { name: 'Play' }));
    expect(session.play).toHaveBeenCalled();
  });

  it('points to the hardware buttons where element.volume does nothing', () => {
    const snap = listeningSnapshot();
    renderWithIntl(<ListenCard snapshot={{ ...snap, playback: { ...snap.playback, volumeSupported: false } }} session={stubSession()} />);
    expect(screen.queryByRole('slider')).toBe(null);
    expect(screen.getByText(/volume buttons/)).toBeInTheDocument();
    expect(screen.queryByRole('switch')).toBe(null);
  });
});

describe('Memory', () => {
  it('lists the slots as buttons named after them and recalls one', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<MemoryCard snapshot={listeningSnapshot({ slots: [...SLOTS, { slotNumber: 3, band: 'LW', frequency: 225000, mode: 'AM', name: '' }] })} session={session} />);
    await user.click(screen.getByRole('button', { name: 'Tune to slot 01, R Australia, 9580 kHz AM, 31 m' }));
    expect(session.recall).toHaveBeenCalledWith(SLOTS[0]);
    expect(screen.getByRole('button', { name: 'Tune to slot 03, 225 kHz AM, LW' })).toBeInTheDocument();
  });

  it('says nothing about an empty list until the host has sent it', () => {
    renderWithIntl(<MemoryCard snapshot={listeningSnapshot({ slots: [], slotsKnown: false })} session={stubSession()} />);
    expect(screen.queryByText('The radio reported no saved memory slots.')).toBe(null);
    expect(screen.queryByRole('list')).toBe(null);
  });

  it('says when there are none, and shows its own refusals', () => {
    renderWithIntl(<MemoryCard snapshot={listeningSnapshot({ slots: [], slotsKnown: true }, { refusal: { seq: 1, group: 'memory', key: 'slot', number: null } })} session={stubSession()} />);
    expect(screen.getByText('The radio reported no saved memory slots.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('That memory slot is no longer on the radio.');
  });
});

describe('regressions', () => {
  it('shows only memory refusals in the Memory card', () => {
    renderWithIntl(<MemoryCard snapshot={listeningSnapshot({ slots: SLOTS }, { refusal: { seq: 1, group: 'tune', key: 'busy', number: null } })} session={stubSession()} />);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('names the guest holding control in a lease refusal', () => {
    const t = (key, values) => `${key}:${values?.number ?? ''}`;
    expect(refusalText(t, { key: 'lease', number: 4 })).toBe('refusal.lease:4');
    expect(refusalText(t, { key: 'lease', number: null })).toBe('refusal.leaseUnknown:');
    expect(refusalText(t, null)).toBe('');
  });

  it('renders the screen lock as on when the session holds it', () => {
    renderWithIntl(<ListenCard snapshot={listeningSnapshot({}, { wakeLockSupported: true, keepScreenOn: true })} session={stubSession()} />);
    expect(screen.getByRole('switch', { name: 'Keep screen on' })).toBeChecked();
  });

  it('shows a dash for readings the radio did not send', () => {
    renderWithIntl(<GuestDisplay state={{ ...listeningSnapshot().listener.state, rssi: null, snr: null }} />);
    expect(screen.queryByRole('meter')).toBe(null);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2);
  });

  it('names the frequency and expands AGC for assistive technology', () => {
    renderWithIntl(<GuestDisplay state={listeningSnapshot().listener.state} />);
    expect(screen.getByText('Frequency:')).toBeInTheDocument();
    expect(screen.getByText('(Automatic gain control)')).toBeInTheDocument();
  });

  it('has a message for every refusal the session can raise', () => {
    const reasons = ['lease', 'control', 'rate', 'slot', 'radio', 'range', 'command', 'busy', 'not-ready', 'no-status', 'mode-unknown', 'out-of-range', 'partial', 'unverifiable', 'error', 'timeout', 'disconnected', 'unknown', 'never-heard-of-it'];
    for (const reason of reasons) {
      const key = refusalKey(reason);
      expect(en.refusal[key], reason).toBeTruthy();
    }
    expect(refusalKey('superseded')).toBe(null);
  });
});
