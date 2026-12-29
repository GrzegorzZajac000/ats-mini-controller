import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import messagesEn from '@/i18n/messages/en/index.js';
import { renderWithIntl } from '../../../tests/utils/render';
import { ROOM, guestSnapshot, listeningSnapshot, stubSession } from '../../../tests/utils/guestSession';
import RemoteGuestView, { PENDING } from './RemoteGuestView';

// What `next/dynamic` is in the App Router (React.lazy under Suspense, the
// `loading` page as the fallback, a failed load throws into the tree), as in
// src/features/bridge/hostMount.test.js. Plain vitest resolves the Pages
// Router one, whose loading logic is not what the page gets.
vi.mock('next/dynamic', async () => {
  const app = await import('next/dist/shared/lib/app-dynamic');
  return { default: app.default.default ?? app.default };
});

// GuestApp arrives through next/dynamic: wait until it has bound the media.
async function renderGuest(initial) {
  const session = stubSession(initial);
  const create = vi.fn(() => session);
  const view = renderWithIntl(<RemoteGuestView createSession={create} />);
  await waitFor(() => expect(session.bindMedia).toHaveBeenCalled());
  return { ...view, session, create };
}

beforeEach(() => { window.location.hash = `#${ROOM}`; });
afterEach(() => { window.location.hash = ''; });

// Order matters for the first test only: it watches ./GuestApp load, and the
// module registry (and next/dynamic's React.lazy) keep it for the rest of
// this file, where it renders at once.
describe('the remote guest page', () => {
  it('shows the inert form until the guest client has loaded, then hands over to it', async () => {
    expect(PENDING).toEqual(guestSnapshot());
    const session = stubSession();
    const create = vi.fn(() => session);
    renderWithIntl(<RemoteGuestView createSession={create} />);
    expect(screen.getByTestId('remote-guest')).toHaveAttribute('data-phase', 'password');
    expect(screen.getByLabelText('Password')).toBeDisabled();
    expect(create).not.toHaveBeenCalled();
    await waitFor(() => expect(session.bindMedia).toHaveBeenCalled());
    expect(create).toHaveBeenCalledWith({ roomId: ROOM });
    expect(screen.getByLabelText('Password')).toBeEnabled();
  });

  it('makes one session for the room in the fragment and hands it the audio elements', async () => {
    const { create, session } = await renderGuest();
    // StrictMode calls the lazy initialiser twice; creating a session is side-effect free.
    expect(create.mock.calls.map(([arg]) => arg)).toEqual(Array(create.mock.calls.length).fill({ roomId: ROOM }));
    const media = session.bindMedia.mock.calls.at(-1)[0];
    expect(media.audio).toBe(screen.getByTestId('remote-audio'));
    expect(media.keepAlive).toBe(screen.getByTestId('remote-keepalive'));
    expect(screen.getByTestId('remote-keepalive')).toHaveAttribute('loop');
    expect(screen.getByTestId('remote-guest')).toHaveAttribute('data-phase', 'password');
  });

  it('has its own bar: a skip link, the state in words, no site navigation', async () => {
    await renderGuest();
    expect(screen.getByRole('link', { name: 'Skip to content' })).toHaveAttribute('href', '#main-content');
    expect(screen.getByText('Shared ATS Mini radio')).toBeInTheDocument();
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBe(null);
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main-content');
  });

  it('does not move focus on arrival, then moves it to every new screen', async () => {
    const { session } = await renderGuest();
    expect(document.body).toHaveFocus();
    session.update({ phase: 'connecting', step: 'server', attempt: 1 });
    expect(screen.getByRole('heading', { name: 'Connecting' }).parentElement).toHaveFocus();
    expect(screen.getByText('Connecting…')).toBeInTheDocument();
    session.update({ phase: 'password', error: { kind: 'password', retryAt: null, seconds: null } });
    expect(screen.getByLabelText('Password')).toHaveFocus();
    session.update({ phase: 'error', error: { kind: 'full' } });
    expect(screen.getByRole('heading', { level: 1, name: 'No free place' })).toHaveFocus();
    session.update({ phase: 'waitingHost', error: null, hostAwaySince: Date.now() });
    expect(screen.getByRole('heading', { level: 1, name: 'The host is away for a moment' })).toHaveFocus();
    expect(screen.getAllByText('Waiting for the host')).toHaveLength(2); // the chip and the step
  });

  it('a second wrong password moves focus back to the field', async () => {
    const { session } = await renderGuest();
    session.update({ phase: 'password', error: { kind: 'password', retryAt: 1000, seconds: 1 } });
    screen.getByRole('button', { name: 'Show password' }).focus();
    session.update({ phase: 'password', error: { kind: 'password', retryAt: 9000, seconds: 8 } });
    expect(screen.getByLabelText('Password')).toHaveFocus();
  });

  it('listening: focus on the page heading, the path and delay in the bar, Disconnect there too', async () => {
    const { session, user } = await renderGuest();
    session.update(listeningSnapshot());
    expect(screen.getByRole('heading', { level: 1, name: 'Listening to ATS Mini' })).toHaveFocus();
    expect(screen.getByText('Relay · 240 ms')).toBeInTheDocument();
    expect(screen.getByText('ATS Mini · firmware 2.42')).toBeInTheDocument();
    const [inBar] = screen.getAllByRole('button', { name: 'Disconnect' });
    await user.click(inBar);
    expect(session.disconnect).toHaveBeenCalled();
  });

  it('losing the link does not move focus', async () => {
    const { session } = await renderGuest();
    session.update(listeningSnapshot());
    const volume = screen.getByRole('slider', { name: 'Volume' });
    volume.focus();
    session.update({ phase: 'reconnecting', attempt: 1 });
    expect(volume).toHaveFocus();
    expect(screen.getByText('Reconnecting…')).toBeInTheDocument();
  });

  it('turns announcements into toasts', async () => {
    const { session } = await renderGuest();
    session.update(listeningSnapshot());
    session.update({ announcement: { seq: 1, key: 'tuned', hz: 9420000, mode: 'AM' } });
    expect(screen.getByText('Tuned to 9420 kHz.')).toBeInTheDocument();
  });

  it('leaves the room when the page is hidden for good, and starts over for a new fragment', async () => {
    const { session, create } = await renderGuest();
    window.dispatchEvent(new Event('pagehide'));
    expect(session.dispose).toHaveBeenCalled();
    session.dispose.mockClear();
    act(() => {
      window.location.hash = '#AAAAAAAAAAAAAAAAAAAAAA';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    // The old room's session is disposed by the unmount, not only by pagehide.
    expect(session.dispose).toHaveBeenCalled();
    // GuestApp is loaded by now, so the new key renders it at once.
    expect(create).toHaveBeenLastCalledWith({ roomId: 'AAAAAAAAAAAAAAAAAAAAAA' });
  });
  it('the skip link moves focus to main and leaves the fragment and the session alone', async () => {
    const { session, create, user } = await renderGuest();
    const calls = create.mock.calls.length;
    await user.click(screen.getByRole('link', { name: 'Skip to content' }));
    expect(screen.getByRole('main')).toHaveFocus();
    expect(window.location.hash).toBe(`#${ROOM}`);
    expect(session.dispose).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(calls);
    expect(screen.getByTestId('remote-guest')).toHaveAttribute('data-phase', 'password');
  });

  it('without StrictMode, arriving at a listener that needs a tap focuses Play, not the heading', async () => {
    const session = stubSession();
    const create = vi.fn(() => session);
    // Same provider as renderWithIntl (fixed clock, error collector) minus StrictMode.
    const intlErrors = [];
    render(
      <NextIntlClientProvider locale="en" messages={messagesEn} timeZone="UTC" now={new Date('2026-09-27T12:00:00Z')} onError={err => intlErrors.push(`${err.code}: ${err.message}`)}>
        <RemoteGuestView createSession={create} />
      </NextIntlClientProvider>,
    );
    await waitFor(() => expect(session.bindMedia).toHaveBeenCalled());
    session.update(listeningSnapshot({}, { playback: { playing: false, needsTap: true, volume: 1, volumeSupported: true } }));
    const focused = document.activeElement;
    expect(focused).toHaveAccessibleName('Play');
    expect(focused).toHaveAttribute('data-focus-target');
    expect(focused.tagName).toBe('BUTTON');
    expect(intlErrors).toEqual([]);
  });
});
