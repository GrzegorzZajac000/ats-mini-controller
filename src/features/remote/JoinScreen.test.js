import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { renderWithIntl } from '../../../tests/utils/render';
import { alerts, guestSnapshot, stubSession } from '../../../tests/utils/guestSession';
import JoinScreen from './JoinScreen';
import StateScreen from './StateScreen';

function Join({ snapshot, session }) {
  const [password, setPassword] = useState('');
  return <JoinScreen snapshot={snapshot} session={session} password={password} onPassword={setPassword} />;
}

afterEach(() => vi.useRealTimers());

describe('the password form', () => {
  it('asks without autofill, autocapitalisation or spellcheck, and can show the password', async () => {
    const { user } = renderWithIntl(<Join snapshot={guestSnapshot()} session={stubSession()} />);
    const field = screen.getByLabelText('Password');
    expect(field).toHaveAttribute('type', 'password');
    expect(field).toHaveAttribute('autocomplete', 'off');
    expect(field).toHaveAttribute('autocapitalize', 'none');
    expect(field).toHaveAttribute('spellcheck', 'false');
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    expect(field).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('is inert until a session exists (before hydration), so nothing can submit it', () => {
    renderWithIntl(<Join snapshot={guestSnapshot()} session={null} />);
    expect(screen.getByLabelText('Password')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  it('checks the typed password before asking the host, then connects inside the submit', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<Join snapshot={guestSnapshot()} session={session} />);
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(alerts()).toBe('Enter the password from the host.');
    await user.type(screen.getByLabelText('Password'), 'short');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(alerts()).toBe('The password from the host has at least 16 characters.');
    await user.clear(screen.getByLabelText('Password'));
    await user.type(screen.getByLabelText('Password'), 'aaaaaaaaaaaaaaaa');
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    expect(alerts()).toBe('This cannot be a shared password. Check what you typed.');
    expect(session.connect).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText('Password'));
    await user.type(screen.getByLabelText('Password'), 'k7m2q9xd4tpew8hn{Enter}');
    expect(session.connect).toHaveBeenCalledWith('k7m2q9xd4tpew8hn');
  });

  it('after a wrong password: a polite status, not an alert, while the button counts down', () => {
    vi.useFakeTimers({ now: 100000, toFake: ['Date', 'setInterval', 'clearInterval'] });
    renderWithIntl(<Join snapshot={guestSnapshot({ error: { kind: 'password', retryAt: 108000, seconds: 8 } })} session={stubSession()} />);
    expect(alerts()).toBe('');
    expect(field()).toHaveTextContent('Wrong password. You can try again in 8 s.');
    expect(politeStatus()).toBe('Wrong password. You can try again in 8 s.');
    expect(screen.getByRole('button', { name: 'Try again in 8 s' })).toBeDisabled();
    expect(screen.getByLabelText('Password')).toHaveAttribute('data-focus-target');
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByRole('button', { name: 'Try again in 5 s' })).toBeDisabled();
    expect(politeStatus()).toBe('Wrong password. You can try again in 8 s.');
    act(() => { vi.advanceTimersByTime(5000); });
    // The clock rounds up: at the deadline itself the true time may still be short of it.
    expect(screen.getByRole('button', { name: 'Try again in 1 s' })).toBeDisabled();
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
    expect(field()).toHaveTextContent('You can try again now.');
    expect(politeStatus()).toBe('You can try again now.');
    expect(alerts()).toBe('');
  });

  it('stays blocked until the host’s real retryAt: 300 ms before it, submit still does nothing', () => {
    vi.useFakeTimers({ now: 107700, toFake: ['Date', 'setInterval', 'clearInterval'] });
    const session = stubSession();
    renderWithIntl(<Join snapshot={guestSnapshot({ error: { kind: 'password', retryAt: 108000, seconds: 8 } })} session={session} />);
    expect(screen.getByRole('button', { name: /Try again in/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'k7m2q9xd4tpew8hn' } });
    fireEvent.submit(screen.getByLabelText('Password').closest('form'));
    expect(session.connect).not.toHaveBeenCalled();
  });

  it('ignores Enter during the wrong-password wait', () => {
    vi.useFakeTimers({ now: 100000, toFake: ['Date', 'setInterval', 'clearInterval'] });
    const session = stubSession();
    renderWithIntl(<Join snapshot={guestSnapshot({ error: { kind: 'password', retryAt: 108000, seconds: 8 } })} session={session} />);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'k7m2q9xd4tpew8hn' } });
    fireEvent.submit(screen.getByLabelText('Password').closest('form'));
    expect(session.connect).not.toHaveBeenCalled();
  });

  it('calls connect synchronously inside the submit gesture (audio unlock)', () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    const session = stubSession();
    renderWithIntl(<Join snapshot={guestSnapshot()} session={session} />);
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'k7m2q9xd4tpew8hn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }));
    expect(session.connect).toHaveBeenCalledWith('k7m2q9xd4tpew8hn');
  });

  it('a wrong password without a wait says so and lets the guest retry at once', () => {
    renderWithIntl(<Join snapshot={guestSnapshot({ error: { kind: 'password', retryAt: null, seconds: null } })} session={stubSession()} />);
    expect(alerts()).toBe('');
    expect(politeStatus()).toBe('Wrong password. Check it and try again.');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeEnabled();
  });
});

// The form's own error paragraph (non-live) and its polite status (the one announcement).
const field = () => document.getElementById(screen.getByLabelText('Password').getAttribute('aria-describedby').split(' ')[0]);
const politeStatus = () => screen.queryAllByRole('status').map(r => r.textContent).filter(Boolean).join(' | ');

describe('connecting', () => {
  it('lists the steps with their state in words, polite, and can be cancelled', async () => {
    const session = stubSession();
    const { user } = renderWithIntl(<Join snapshot={guestSnapshot({ phase: 'connecting', step: 'password', attempt: 1 })} session={session} />);
    const steps = screen.getByRole('heading', { name: 'Connecting' }).parentElement;
    expect(steps).toHaveAttribute('data-focus-target');
    const list = within(steps).getByRole('list');
    expect(list).toHaveAttribute('aria-live', 'polite');
    for (const li of within(list).getAllByRole('listitem')) expect(li).toHaveAttribute('aria-atomic', 'true');
    expect(within(list).getAllByRole('listitem').map(li => li.textContent)).toEqual([
      'Reaching the server — done', 'Checking the password — in progress', 'Connecting to the radio — not started yet',
    ]);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(session.cancel).toHaveBeenCalled();
  });

  it('says when it is about to try again', () => {
    renderWithIntl(<Join snapshot={guestSnapshot({ phase: 'connecting', step: null, attempt: 1, retryAt: 5000 })} session={stubSession()} />);
    expect(screen.getByText('Trying again (attempt 2 of 3)')).toBeInTheDocument();
  });
});

describe('waiting on a busy host', () => {
  it('says the radio is busy letting someone in while the room answers busy, without an attempt line', () => {
    renderWithIntl(<Join snapshot={guestSnapshot({ phase: 'connecting', step: null, attempt: 0, retryAt: 5000, busySince: 1000 })} session={stubSession()} />);
    expect(screen.getByText('The radio is busy letting someone else in — trying again…')).toBeInTheDocument();
    expect(screen.queryByText(/attempt/)).toBe(null);
  });
});

describe('the progress line', () => {
  const live = () => screen.getByRole('group', { name: 'Connecting' }).querySelector('p[aria-live="polite"]');
  const BUSY = 'The radio is busy letting someone else in — trying again…';

  it('also says busy while the server step is in progress', () => {
    renderWithIntl(<Join snapshot={guestSnapshot({ phase: 'connecting', step: 'server', attempt: 0, busySince: 1000 })} session={stubSession()} />);
    expect(live()).toHaveTextContent(BUSY);
  });

  it('shows only the attempt line once an attempt was dropped after busy waits', () => {
    renderWithIntl(<Join snapshot={guestSnapshot({ phase: 'connecting', step: null, attempt: 1, retryAt: 5000, busySince: 1000 })} session={stubSession()} />);
    expect(live()).toHaveTextContent('Trying again (attempt 2 of 3)');
    expect(screen.queryByText(BUSY)).toBe(null);
  });

  it('is one always-present polite region, empty when there is nothing to say', () => {
    renderWithIntl(<Join snapshot={guestSnapshot({ phase: 'connecting', step: 'password', attempt: 0 })} session={stubSession()} />);
    expect(live()).toBeEmptyDOMElement();
  });
});

describe('message screens', () => {
  it.each([
    [{ phase: 'invalid' }, 'Invalid link', null],
    [{ phase: 'ended' }, 'This session has ended', null],
    [{ phase: 'stopped' }, 'The host stopped sharing', null],
    [{ phase: 'kicked' }, 'The host disconnected you', 'Join again'],
    [{ phase: 'error', error: { kind: 'full' } }, 'No free place', 'Try again'],
    [{ phase: 'error', error: { kind: 'version' } }, 'Different app versions', 'Try again'],
    [{ phase: 'error', error: { kind: 'failed' } }, 'Couldn’t connect', 'Try again'],
    [{ phase: 'error', error: { kind: 'server' } }, 'Can’t reach the sharing server', 'Try again'],
    [{ phase: 'error', error: { kind: 'busy' } }, 'The radio is busy', 'Try again'],
    [{ phase: 'error', error: { kind: 'somethingNew' } }, 'Couldn’t connect', 'Try again'],
  ])('%o: its own heading, text and action', async (patch, title, action) => {
    const session = stubSession();
    const { user } = renderWithIntl(<StateScreen snapshot={guestSnapshot(patch)} session={session} />);
    const heading = screen.getByRole('heading', { level: 1, name: title });
    expect(heading).toHaveAttribute('data-focus-target');
    expect(screen.getByRole('region', { name: title })).toHaveAccessibleDescription(/.+/);
    if (action) {
      await user.click(screen.getByRole('button', { name: action }));
      expect(session.retry).toHaveBeenCalled();
    } else {
      expect(screen.queryByRole('button')).toBe(null);
    }
  });

  it('counts down the host’s grace period and can be cancelled', async () => {
    vi.useFakeTimers({ now: 60000, toFake: ['Date', 'setInterval', 'clearInterval'] });
    const session = stubSession();
    renderWithIntl(<StateScreen snapshot={guestSnapshot({ phase: 'waitingHost', hostAwaySince: 42000 })} session={session} />);
    expect(screen.getByRole('heading', { name: 'The host is away for a moment' })).toBeInTheDocument();
    expect(screen.getByText('1:57')).toBeInTheDocument();
    expect(screen.getByText('1:57 left')).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByText('1:55')).toBeInTheDocument();
    screen.getByRole('button', { name: 'Cancel' }).click();
    expect(session.cancel).toHaveBeenCalled();
  });
});
