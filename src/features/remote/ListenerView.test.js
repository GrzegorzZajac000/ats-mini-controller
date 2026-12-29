import { act, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'next-intl';
import messages from '@/i18n/messages/en/index.js';
import { renderWithIntl } from '../../../tests/utils/render';
import { SESSION, SLOTS, alerts, listeningSnapshot, stubSession } from '../../../tests/utils/guestSession';
import GuestToasts, { describeAnnouncement } from './GuestToasts';
import ListenerView from './ListenerView';

const t = createTranslator({ locale: 'en', messages, namespace: 'RemoteGuest' });

describe('the listener view', () => {
  it('shows the radio, Listen and Control, and names the page for the lock screen', () => {
    const session = stubSession();
    renderWithIntl(<ListenerView snapshot={listeningSnapshot({ lease: { holder: 'me00000001', number: null } })} session={session} />);
    expect(screen.getByRole('heading', { level: 1, name: 'Listening to ATS Mini' })).toHaveAttribute('data-focus-target');
    expect(screen.getByRole('region', { name: 'Radio display' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Listen' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Control' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument();
    expect(session.setMediaTitle).toHaveBeenCalledWith('ATS Mini · 9580 kHz', 'Remote radio');
  });

  it('listening only: a note, no Control and no Memory', () => {
    renderWithIntl(<ListenerView snapshot={listeningSnapshot({ session: { ...listeningSnapshot().listener.session, control: false } })} session={stubSession()} />);
    expect(screen.getByText('The host allows listening only.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Control' })).toBe(null);
    expect(screen.queryByRole('region', { name: 'Memory' })).toBe(null);
  });

  it('hides Memory while another guest controls', () => {
    renderWithIntl(<ListenerView snapshot={listeningSnapshot({ lease: { holder: 'other00001', number: 2 } })} session={stubSession()} />);
    expect(screen.getByRole('region', { name: 'Control' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Memory' })).toBe(null);
  });

  it('asks for a tap when the browser blocks the sound, with focus on Play', async () => {
    const session = stubSession();
    const snap = listeningSnapshot({}, { playback: { playing: false, needsTap: true, volume: 1, volumeSupported: true } });
    const { user } = renderWithIntl(<ListenerView snapshot={snap} session={session} />);
    const play = within(screen.getByRole('region', { name: 'Tap to start the sound' })).getByRole('button', { name: 'Play' });
    expect(play).toHaveFocus();
    await user.click(play);
    expect(session.play).toHaveBeenCalled();
  });

  it('says it is reconnecting in a status region that was already there', () => {
    const snap = listeningSnapshot();
    const { rerender } = renderWithIntl(<ListenerView snapshot={snap} session={stubSession()} />);
    const regions = screen.getAllByRole('status');
    rerender(<ListenerView snapshot={{ ...snap, phase: 'reconnecting', attempt: 2 }} session={stubSession()} />);
    expect(regions.some(r => /reconnecting \(attempt 2 of 3\)/.test(r.textContent))).toBe(true);
  });

  it('warns when the host lost the radio or the audio input', () => {
    renderWithIntl(<ListenerView snapshot={listeningSnapshot({ radioLost: true, audioLost: true })} session={stubSession()} />);
    expect(screen.getByText(/The radio is disconnected from the host’s computer/)).toBeInTheDocument();
    expect(screen.getByText(/No sound from the host’s audio input/)).toBeInTheDocument();
  });

  it('has Disconnect at the bottom', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<ListenerView snapshot={listeningSnapshot()} session={session} />);
    await user.click(screen.getByRole('button', { name: 'Disconnect' }));
    expect(session.disconnect).toHaveBeenCalled();
  });
});

describe('the listener view: focus and announcements', () => {
  const tapSnap = () => listeningSnapshot({}, { playback: { playing: false, needsTap: true, volume: 1, volumeSupported: true } });

  it('hands focus to Play/Pause after the tap card goes, only when focus fell to <body>', () => {
    const snap = tapSnap();
    const { rerender } = renderWithIntl(<ListenerView snapshot={snap} session={stubSession()} />);
    expect(within(screen.getByRole('region', { name: 'Tap to start the sound' })).getByRole('button', { name: 'Play' })).toHaveFocus();
    rerender(<ListenerView snapshot={listeningSnapshot()} session={stubSession()} />);
    expect(document.activeElement.hasAttribute('data-listen-toggle')).toBe(true);
  });

  it('leaves focus alone when it sits outside the view (the bar)', () => {
    const snap = tapSnap();
    const { rerender } = renderWithIntl(<><button type="button">bar</button><ListenerView snapshot={snap} session={stubSession()} /></>);
    const outside = screen.getByRole('button', { name: 'bar' });
    outside.focus();
    rerender(<><button type="button">bar</button><ListenerView snapshot={listeningSnapshot()} session={stubSession()} /></>);
    expect(outside).toHaveFocus();
  });

  it('moves focus to the heading when the Control card goes away under the user', () => {
    const snap = listeningSnapshot({ lease: { holder: 'me00000001', number: null } });
    const { rerender } = renderWithIntl(<ListenerView snapshot={snap} session={stubSession()} />);
    screen.getByRole('button', { name: 'Next band' }).focus();
    rerender(<ListenerView snapshot={listeningSnapshot({ session: { ...SESSION, control: false } })} session={stubSession()} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('moves focus to the heading when the Memory card goes away under the user', () => {
    const snap = listeningSnapshot({ lease: { holder: 'me00000001', number: null }, slots: SLOTS });
    const { rerender } = renderWithIntl(<ListenerView snapshot={snap} session={stubSession()} />);
    screen.getByRole('button', { name: /Tune to slot 01/ }).focus();
    rerender(<ListenerView snapshot={listeningSnapshot({ lease: { holder: 'other00001', number: 2 }, slots: SLOTS })} session={stubSession()} />);
    expect(screen.queryByRole('region', { name: 'Memory' })).toBe(null);
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('moves focus to the heading when the one focused slot goes away but its card stays', () => {
    const snap = listeningSnapshot({ lease: { holder: 'me00000001', number: null }, slots: SLOTS });
    const { rerender } = renderWithIntl(<ListenerView snapshot={snap} session={stubSession()} />);
    screen.getByRole('button', { name: /Tune to slot 01/ }).focus();
    rerender(<ListenerView snapshot={listeningSnapshot({ lease: { holder: 'me00000001', number: null }, slots: [] })} session={stubSession()} />);
    expect(screen.getByRole('region', { name: 'Memory' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('keeps focus where it is when a card goes away and focus was elsewhere', () => {
    const snap = listeningSnapshot({ lease: { holder: 'me00000001', number: null } });
    const { rerender } = renderWithIntl(<><button type="button">bar</button><ListenerView snapshot={snap} session={stubSession()} /></>);
    screen.getByRole('button', { name: 'bar' }).focus();
    rerender(<><button type="button">bar</button><ListenerView snapshot={listeningSnapshot({ session: { ...SESSION, control: false } })} session={stubSession()} /></>);
    expect(screen.getByRole('button', { name: 'bar' })).toHaveFocus();
  });

  it('announces "Reconnected" once, politely, when the link comes back', () => {
    const snap = listeningSnapshot();
    const { rerender } = renderWithIntl(<ListenerView snapshot={{ ...snap, phase: 'reconnecting', attempt: 1 }} session={stubSession()} />);
    const text = () => screen.getAllByRole('status').map(r => r.textContent).join('|');
    expect(text()).not.toContain('Reconnected');
    rerender(<ListenerView snapshot={snap} session={stubSession()} />);
    expect(text()).toContain('Reconnected');
    rerender(<ListenerView snapshot={{ ...snap, phase: 'reconnecting', attempt: 1 }} session={stubSession()} />);
    expect(text()).not.toContain('Reconnected');
  });

  it('clears "Reconnected" after 6 s', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const snap = listeningSnapshot();
      const { rerender } = renderWithIntl(<ListenerView snapshot={{ ...snap, phase: 'reconnecting', attempt: 1 }} session={stubSession()} />);
      rerender(<ListenerView snapshot={snap} session={stubSession()} />);
      const text = () => screen.getAllByRole('status').map(r => r.textContent).join('|');
      expect(text()).toContain('Reconnected');
      act(() => { vi.advanceTimersByTime(6000); });
      expect(text()).not.toContain('Reconnected');
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not announce it on the first listening render', () => {
    renderWithIntl(<ListenerView snapshot={listeningSnapshot()} session={stubSession()} />);
    expect(screen.getAllByRole('status').map(r => r.textContent).join('|')).not.toContain('Reconnected');
  });
});

describe('the guest’s toasts', () => {
  it('word every announcement, and nothing else', () => {
    expect(describeAnnouncement(t, { key: 'tuned', hz: 9420000, mode: 'AM' })).toEqual(['Tuned to 9420 kHz.', 'success']);
    expect(describeAnnouncement(t, { key: 'recalled', slotNumber: 4, hz: 100000000, mode: 'FM' })).toEqual(['Tuned to slot 04, 100.00 MHz.', 'success']);
    expect(describeAnnouncement(t, { key: 'changed', field: 'bandName', value: '25 m' })).toEqual(['Band: 25 m.', 'success']);
    expect(describeAnnouncement(t, { key: 'changed', field: 'frequencyHz', value: 9585000, mode: 'AM' })).toEqual(['Frequency: 9585 kHz.', 'success']);
    expect(describeAnnouncement(t, { key: 'notice', kind: 'controlOff' })).toEqual(['The host turned control off.', 'info']);
    expect(describeAnnouncement(t, { key: 'notice', kind: 'audioLost' })[1]).toBe('warning');
    expect(describeAnnouncement(t, { key: 'notice', kind: 'iceRestart' })).toBe(null);
    expect(describeAnnouncement(t, { key: 'changed', field: 'constructor', value: 1 })).toBe(null);
    expect(describeAnnouncement(t, null)).toBe(null);
  });

  it('show each announcement once, warnings in the alert region, for at least 6 s', () => {
    vi.useFakeTimers();
    const { rerender } = renderWithIntl(<GuestToasts announcement={null} />, { fakeTimers: true });
    rerender(<GuestToasts announcement={{ seq: 1, key: 'tuned', hz: 9420000, mode: 'AM' }} />);
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('Tuned to 9420 kHz.');
    rerender(<GuestToasts announcement={{ seq: 1, key: 'tuned', hz: 9420000, mode: 'AM' }} />);
    expect(screen.getAllByText('Tuned to 9420 kHz.')).toHaveLength(1);
    rerender(<GuestToasts announcement={{ seq: 2, key: 'notice', kind: 'radioLost' }} />);
    expect(alerts()).toContain('The radio is disconnected from the host’s computer.');
    act(() => { vi.advanceTimersByTime(5999); });
    expect(screen.getByText('Tuned to 9420 kHz.')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(1); });
    expect(screen.queryByText('Tuned to 9420 kHz.')).toBe(null);
  });
});

describe('the guest’s own changes', () => {
  const region = () => screen.getByTestId('guest-changes');
  const change = seq => ({ seq, key: 'changed', field: 'stepIdx', value: 3 });

  it('show no toast, only a visually hidden polite status, and say the same text twice', () => {
    vi.useFakeTimers();
    const { rerender } = renderWithIntl(<GuestToasts announcement={null} />, { fakeTimers: true });
    expect(region()).toHaveAttribute('role', 'status');
    expect(region().textContent).toBe('');
    rerender(<GuestToasts announcement={change(1)} />);
    expect(region().textContent.replace('\u200b', '')).toBe('Step: 3.');
    expect(screen.queryByRole('button', { name: /dismiss/i })).toBe(null);
    const first = region().textContent;
    rerender(<GuestToasts announcement={change(2)} />);
    expect(region().textContent).not.toBe(first);
    expect(region().textContent.replace('\u200b', '')).toBe('Step: 3.');
    expect(region().className).toMatch(/hidden/);
    // a toast-worthy announcement still shows one
    rerender(<GuestToasts announcement={{ seq: 3, key: 'tuned', hz: 9420000, mode: 'AM' }} />);
    expect(screen.getByText('Tuned to 9420 kHz.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: /dismiss/i })).toHaveLength(1);
  });
});

describe('the guest’s own changes: the same text after another announcement', () => {
  it('is a change again (alternation follows the previous spoken text, not the sequence number)', () => {
    vi.useFakeTimers();
    const { rerender } = renderWithIntl(<GuestToasts announcement={null} />, { fakeTimers: true });
    const region = () => screen.getByTestId('guest-changes').textContent;
    rerender(<GuestToasts announcement={{ seq: 1, key: 'changed', field: 'stepIdx', value: 3 }} />);
    const first = region();
    // seq 2 is a toast: it never reaches the hidden region
    rerender(<GuestToasts announcement={{ seq: 2, key: 'tuned', hz: 9420000, mode: 'AM' }} />);
    rerender(<GuestToasts announcement={{ seq: 3, key: 'changed', field: 'stepIdx', value: 3 }} />);
    expect(region()).not.toBe(first);
    expect(region().replace('\u200b', '')).toBe('Step: 3.');
  });
});

describe('listener view accessibility', () => {
  const tapSnap = () => listeningSnapshot({}, { playback: { playing: false, needsTap: true, volume: 1, volumeSupported: true } });

  it('puts data-focus-target on Play (not the heading) while a tap is needed, without StrictMode', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ListenerView snapshot={tapSnap()} session={stubSession()} />
      </NextIntlClientProvider>,
    );
    const play = within(screen.getByRole('region', { name: 'Tap to start the sound' })).getByRole('button', { name: 'Play' });
    expect(play).toHaveAttribute('data-focus-target');
    expect(screen.getByRole('heading', { level: 1 })).not.toHaveAttribute('data-focus-target');
  });

  it('keeps the heading as the focus target when no tap is needed', () => {
    renderWithIntl(<ListenerView snapshot={listeningSnapshot()} session={stubSession()} />);
    expect(screen.getByRole('heading', { level: 1 })).toHaveAttribute('data-focus-target');
    expect(document.querySelectorAll('[data-focus-target]')).toHaveLength(1);
  });

  it('disables Play/Pause with a visible reason while reconnecting, and ignores clicks', async () => {
    const session = stubSession();
    const snap = { ...listeningSnapshot(), phase: 'reconnecting', attempt: 1 };
    const { user } = renderWithIntl(<ListenerView snapshot={snap} session={session} />);
    const pause = within(screen.getByRole('region', { name: 'Listen' })).getByRole('button', { name: 'Pause' });
    expect(pause).toHaveAttribute('aria-disabled', 'true');
    const reason = document.getElementById(pause.getAttribute('aria-describedby'));
    expect(reason).toHaveTextContent(/reconnecting \(attempt 1 of 3\)/);
    await user.click(pause);
    expect(session.pause).not.toHaveBeenCalled();
  });

  it('moves focus to Play/Pause when the tap card goes away after a tap', async () => {
    const session = stubSession();
    const tap = tapSnap();
    const ui = snap => (
      <NextIntlClientProvider locale="en" messages={messages}>
        <ListenerView snapshot={snap} session={session} />
      </NextIntlClientProvider>
    );
    const { rerender } = render(ui(tap));
    const play = within(screen.getByRole('region', { name: 'Tap to start the sound' })).getByRole('button', { name: 'Play' });
    act(() => play.focus());
    expect(play).toHaveFocus();
    await act(async () => { play.click(); });
    expect(session.play).toHaveBeenCalled();
    rerender(ui({ ...tap, playback: { ...tap.playback, playing: true, needsTap: false } }));
    const toggle = within(screen.getByRole('region', { name: 'Listen' })).getByRole('button', { name: 'Pause' });
    expect(document.activeElement).toBe(toggle);
  });

  it('does not steal focus on later updates', () => {
    const session = stubSession();
    const snap = listeningSnapshot();
    const { rerender } = renderWithIntl(<ListenerView snapshot={snap} session={session} />);
    const other = screen.getByRole('button', { name: 'Disconnect' });
    act(() => other.focus());
    rerender(<ListenerView snapshot={{ ...snap, listener: { ...snap.listener, state: { ...snap.listener.state, rssi: 50 } } }} session={session} />);
    expect(other).toHaveFocus();
  });

  it('disables the tap card Play while reconnecting, like Listen', async () => {
    const session = stubSession();
    const snap = { ...tapSnap(), phase: 'reconnecting', attempt: 1 };
    const { user } = renderWithIntl(<ListenerView snapshot={snap} session={session} />);
    const play = within(screen.getByRole('region', { name: 'Tap to start the sound' })).getByRole('button', { name: 'Play' });
    expect(play).toHaveAttribute('aria-disabled', 'true');
    expect(document.getElementById(play.getAttribute('aria-describedby'))).toHaveTextContent(/reconnecting/);
    await user.click(play);
    expect(session.play).not.toHaveBeenCalled();
  });
});
