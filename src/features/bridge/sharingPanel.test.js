import { readFileSync } from 'node:fs';
import path from 'node:path';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import bridgeDe from '@/i18n/messages/de/Bridge.json';
import bridgeEn from '@/i18n/messages/en/Bridge.json';
import bridgeIt from '@/i18n/messages/it/Bridge.json';
import bridgePl from '@/i18n/messages/pl/Bridge.json';
import { resetBridgeStore, setBridgeState } from '@/shell/bridgeStore';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import SharingPanel from './SharingPanel/SharingPanel';

const FRAME = { version: 242, frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 35, rssi: 42, snr: 18 };
const LINK = 'https://atsminiradio.test/en/remote#Usxh8pRpCcE4iSik0cXOTw';
const PW = 'k7m2q9xd4tpew8hn';
const confirmed = (extra = {}) => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed', ...extra });
const lineIn = { kind: 'audioinput', deviceId: 'usb', label: 'USB Audio CODEC' };
const connected = (audio = {}) => makeDeviceControl({
  serial: { connected: true, transport: 'ble' },
  audio: { audioActive: true, inputDevices: [lineIn], inputId: 'usb', ...audio },
});
const actions = () => ({
  openDialog: vi.fn(), closeDialog: vi.fn(), start: vi.fn(), cancel: vi.fn(), askStop: vi.fn(), askFirmware: vi.fn(),
  dismissConfirm: vi.fn(), stop: vi.fn(async () => {}), setControl: vi.fn(), takeControlBack: vi.fn(), kick: vi.fn(),
  togglePanel: vi.fn(), closePanel: vi.fn(), setTabMuted: vi.fn(),
});
const view = (over = {}) => ({
  dialogOpen: true, panelOpen: false, confirm: null, stage: 'setup', steps: { volume: 'todo', session: 'todo', link: 'todo' },
  volume: null, error: null, link: null, password: null, control: false, session: null, ...over,
});
const sharing = (over = {}) => view({
  stage: 'active', link: LINK, password: PW, steps: { volume: 'done', session: 'done', link: 'done' },
  session: { phase: 'sharing', signaling: 'online', turn: 'ok', control: false, lockedOut: false, radioLost: false, audioLost: false, guests: [] },
  ...over,
});

describe('Sharing panel', () => {
  beforeEach(() => {
    resetBridgeStore();
    Element.prototype.checkVisibility = function checkVisibility() { return !this.closest('[data-test-hidden]'); };
  });
  afterEach(() => { delete Element.prototype.checkVisibility; });
  const guests = [
    { guestId: 'guest001', label: 1, since: Date.UTC(2026, 9, 2, 12, 3), path: 'relay', rttMs: 240, controlling: true },
    { guestId: 'guest002', label: 2, since: Date.UTC(2026, 9, 2, 12, 10), path: 'direct', rttMs: 35, controlling: false },
  ];

  it('lists guests with named actions, the control switch and Stop', async () => {
    const a = actions();
    const v = sharing({ panelOpen: true, control: true, session: { ...sharing().session, guests, control: true } });
    const { user } = renderWithDevice(<SharingPanel view={v} actions={a} />, { status: confirmed(), control: connected() });
    const panel = screen.getByRole('complementary', { name: 'Sharing' });
    expect(panel).toHaveAttribute('id', 'bridge-sharing-panel');
    const items = within(panel).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('Guest 1Controlling');
    // Local time in the page's locale (the suite runs in UTC).
    expect(items[0]).toHaveTextContent('Since 12:03 PM · relay · 240 ms');
    await user.click(within(panel).getByRole('button', { name: 'Take control back from Guest 1' }));
    expect(a.takeControlBack).toHaveBeenCalled();
    await user.click(within(panel).getByRole('button', { name: 'Disconnect Guest 2' }));
    expect(a.kick).toHaveBeenCalledWith('guest002');
    await user.click(within(panel).getByRole('switch', { name: 'Guests can control the radio' }));
    expect(a.setControl).toHaveBeenCalledWith(false);
    await user.click(within(panel).getByRole('button', { name: 'Stop sharing' }));
    expect(a.askStop).toHaveBeenCalled();
  });

  it('Escape closes it; it is hidden while closed', () => {
    const a = actions();
    const { rerender } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={a} />, { status: confirmed(), control: connected() });
    fireEvent.keyDown(screen.getByRole('complementary', { name: 'Sharing' }), { key: 'Escape' });
    expect(a.closePanel).toHaveBeenCalled();
    rerender(<SharingPanel view={sharing({ panelOpen: false })} actions={a} />);
    expect(screen.queryByRole('complementary', { name: 'Sharing' })).toBeNull();
  });

  it('says what is wrong: server, relay, lockout, radio, audio input', () => {
    const control = connected();
    const v = sharing({ panelOpen: true, session: { ...sharing().session, signaling: 'reconnecting', turn: 'unavailable', lockedOut: true, radioLost: true, audioLost: true } });
    renderWithDevice(<SharingPanel view={v} actions={actions()} />, { status: confirmed(), control });
    const panel = screen.getByRole('complementary', { name: 'Sharing' });
    expect(panel).toHaveTextContent(/Reconnecting to the sharing server/);
    expect(panel).toHaveTextContent(/Relay server unavailable/);
    expect(panel).toHaveTextContent(/Too many wrong passwords/);
    expect(panel).toHaveTextContent(/The radio is disconnected/);
    fireEvent.change(within(panel).getByRole('combobox', { name: 'Audio input' }), { target: { value: 'usb' } });
    expect(control.audio.selectInput).toHaveBeenCalledWith('usb');
  });

  it('names the link’s copy button for what it does, and announces the copy apart from it', async () => {
    const control = connected();
    const { user } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={actions()} />, { status: confirmed(), control });
    const panel = screen.getByRole('complementary', { name: 'Sharing' });
    expect(within(panel).queryByRole('button', { name: 'Link copied' })).toBeNull();
    await user.click(within(panel).getByRole('button', { name: 'Copy link' }));
    expect(await navigator.clipboard.readText()).toBe(LINK);
    expect(control.toast.showToast).toHaveBeenCalledWith('Link copied', 'success', 6000);
    expect(within(panel).getByRole('button', { name: 'Copy link' })).toBeInTheDocument();
  });

  it('Stop sharing carries the circle-stop icon', () => {
    renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={actions()} />, { status: confirmed(), control: connected() });
    const icon = screen.getByRole('button', { name: 'Stop sharing' }).querySelector('svg');
    expect(icon.getAttribute('class')).toContain('lucide-circle-stop');
  });

  it('warns about the relay in the toast’s own words, in every locale', () => {
    for (const [locale, m] of Object.entries({ en: bridgeEn, pl: bridgePl, it: bridgeIt, de: bridgeDe })) {
      expect(m.panel.state.turn, locale).toBe(m.toast.turnUnavailable);
    }
  });

  it('closes on an outside press and when focus leaves it, not for dialogs, toasts or the chip', async () => {
    const a = actions();
    const { user } = renderWithDevice(
      <>
        <button type="button" aria-controls="bridge-sharing-panel">Sharing chip</button>
        <button type="button">Elsewhere</button>
        <dialog open><button type="button">In a dialog</button></dialog>
        <SharingPanel view={sharing({ panelOpen: true })} actions={a} />
      </>,
      { status: confirmed(), control: connected() },
    );
    const panel = screen.getByRole('complementary', { name: 'Sharing' });
    await user.click(within(panel).getByRole('button', { name: 'Copy link' }));
    expect(a.closePanel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Sharing chip' }));
    expect(a.closePanel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'In a dialog' }));
    expect(a.closePanel).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Elsewhere' }));
    expect(a.closePanel).toHaveBeenCalledTimes(1);
    a.closePanel.mockClear();
    within(panel).getByRole('button', { name: 'Close panel' }).focus();
    screen.getByRole('button', { name: 'Elsewhere' }).focus();
    expect(a.closePanel).toHaveBeenCalled();
  });

  it('gives focus back to the chip when it closes', () => {
    const a = actions();
    const v = open => <><button type="button" aria-controls="bridge-sharing-panel">Sharing chip</button><SharingPanel view={sharing({ panelOpen: open })} actions={a} /></>;
    const { rerender } = renderWithDevice(v(true), { status: confirmed(), control: connected() });
    const panel = screen.getByRole('complementary', { name: 'Sharing' });
    panel.focus();
    expect(panel).toHaveFocus();
    rerender(v(false));
    expect(screen.getByRole('button', { name: 'Sharing chip' })).toHaveFocus();
  });

  it('offers an empty "Choose an input…" so the same re-plugged card can be picked again', () => {
    const control = connected();
    const v = sharing({ panelOpen: true, session: { ...sharing().session, audioLost: true } });
    renderWithDevice(<SharingPanel view={v} actions={actions()} />, { status: confirmed(), control });
    const select = screen.getByRole('combobox', { name: 'Audio input' });
    expect(select).toHaveValue('');
    expect(within(select).getByRole('option', { name: 'Choose an input…' })).toHaveValue('');
    fireEvent.change(select, { target: { value: 'usb' } });
    expect(control.audio.selectInput).toHaveBeenCalledWith('usb');
  });

  it('says the sharing server is unreachable while the store says signaling is lost', () => {
    renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={actions()} />, { status: confirmed(), control: connected() });
    const panel = screen.getByRole('complementary', { name: 'Sharing' });
    expect(panel).not.toHaveTextContent(/Can’t reach the sharing server/);
    act(() => setBridgeState({ signalingLost: true }));
    expect(panel).toHaveTextContent(/Can’t reach the sharing server/);
  });

  it('returns focus to the VISIBLE chip, not a display:none one', () => {
    const a = actions();
    const v = open => (
      <>
        <span data-test-hidden=""><button type="button" aria-controls="bridge-sharing-panel">Hidden chip</button></span>
        <button type="button" aria-controls="bridge-sharing-panel">Visible chip</button>
        <SharingPanel view={sharing({ panelOpen: open })} actions={a} />
      </>
    );
    const { rerender } = renderWithDevice(v(true), { status: confirmed(), control: connected() });
    screen.getByRole('complementary', { name: 'Sharing' }).focus();
    rerender(v(false));
    expect(screen.getByRole('button', { name: 'Visible chip' })).toHaveFocus();
  });

  it('its state lines are plain text, not a live region (the toasts announce them)', () => {
    const v = sharing({ panelOpen: true, session: { ...sharing().session, lockedOut: true } });
    renderWithDevice(<SharingPanel view={v} actions={actions()} />, { status: confirmed(), control: connected() });
    const panel = screen.getByRole('complementary', { name: 'Sharing' });
    expect(panel).toHaveTextContent(/Too many wrong passwords/);
    expect(within(panel).queryByRole('status')).toBeNull();
  });

  // Below 640 px (a desktop window at 400% zoom is 320 px wide) the card must
  // keep inside the window, clear of the BottomBar, and reach Stop however
  // short the window is (WCAG 1.4.10). Layout cannot be measured in jsdom:
  // these read the stylesheet.
  it('fits a 320 px window: inside the edges, above the BottomBar, scrolls as one; header and guest names wrap', () => {
    const scss = readFileSync(path.resolve(__dirname, 'SharingPanel/SharingPanel.module.scss'), 'utf8');
    const panel = scss.slice(scss.indexOf('.panel {'), scss.indexOf('\n}\n', scss.indexOf('.panel {')));
    const mobile = panel.slice(panel.indexOf('@include mobile {'));
    expect(panel).toMatch(/max-width: calc\(100vw - var\(--space-8\)\)/);
    expect(mobile).toMatch(/left: var\(--space-4\);/);
    expect(mobile).toMatch(/width: auto;/);
    expect(mobile).toMatch(/bottom: calc\(68px \+ var\(--space-2\)/);
    expect(mobile).toMatch(/overflow-y: auto;/);
    expect(scss).toMatch(/\.body \{[\s\S]*?@include mobile \{[^}]*flex: 1 0 auto;/);
    expect(scss).toMatch(/\.heading \{[^}]*flex-wrap: wrap;/);
    expect(scss).toMatch(/\.guestName \{[^}]*flex-wrap: wrap;/);
  });

  // WCAG 2.4.3 (and the project rule: never <body>): what had focus can go
  // away under the user. Focus then stays in the panel, so Escape still closes it.
  describe('focus when what had it is gone', () => {
    const panelWith = session => sharing({ panelOpen: true, control: true, session: { ...sharing().session, control: true, ...session } });
    // Opening moves focus into the panel on the next frame: let it land first.
    const opened = () => vi.waitFor(() => expect(screen.getByRole('complementary', { name: 'Sharing' })).toHaveFocus());

    it('"Take control back" goes away: focus moves to that guest’s Disconnect', async () => {
      const a = actions();
      const { user, rerender } = renderWithDevice(<SharingPanel view={panelWith({ guests })} actions={a} />, { status: confirmed(), control: connected() });
      await opened();
      await user.click(screen.getByRole('button', { name: 'Take control back from Guest 1' }));
      rerender(<SharingPanel view={panelWith({ guests: guests.map(g => ({ ...g, controlling: false })) })} actions={a} />);
      expect(screen.getByRole('button', { name: 'Disconnect Guest 1' })).toHaveFocus();
    });

    it('a disconnected guest’s row goes away: focus moves to the next guest’s Disconnect, then to the Guests heading', async () => {
      const a = actions();
      const { user, rerender } = renderWithDevice(<SharingPanel view={panelWith({ guests })} actions={a} />, { status: confirmed(), control: connected() });
      await opened();
      await user.click(screen.getByRole('button', { name: 'Disconnect Guest 1' }));
      rerender(<SharingPanel view={panelWith({ guests: [guests[1]] })} actions={a} />);
      expect(screen.getByRole('button', { name: 'Disconnect Guest 2' })).toHaveFocus();
      rerender(<SharingPanel view={panelWith({ guests: [] })} actions={a} />);
      expect(screen.getByRole('heading', { name: 'Guests' })).toHaveFocus();
      fireEvent.keyDown(document.activeElement, { key: 'Escape' });
      expect(a.closePanel).toHaveBeenCalled();
    });

    it('the audio input picker goes away once the input works again: focus moves to the Guests heading', async () => {
      const a = actions();
      const { rerender } = renderWithDevice(<SharingPanel view={panelWith({ guests, audioLost: true })} actions={a} />, { status: confirmed(), control: connected() });
      await opened();
      act(() => screen.getByRole('combobox', { name: 'Audio input' }).focus());
      rerender(<SharingPanel view={panelWith({ guests, audioLost: false })} actions={a} />);
      expect(document.activeElement).not.toBe(document.body);
      expect(screen.getByRole('heading', { name: 'Guests' })).toHaveFocus();
      fireEvent.keyDown(document.activeElement, { key: 'Escape' });
      expect(a.closePanel).toHaveBeenCalled();
    });

    it('leaves focus alone when what had it is still there', async () => {
      const a = actions();
      const { user, rerender } = renderWithDevice(<SharingPanel view={panelWith({ guests })} actions={a} />, { status: confirmed(), control: connected() });
      await opened();
      await user.click(screen.getByRole('button', { name: 'Copy link' }));
      rerender(<SharingPanel view={panelWith({ guests: [guests[1]] })} actions={a} />);
      expect(screen.getByRole('button', { name: 'Copy link' })).toHaveFocus();
    });
  });

  it('a guest’s "since" is the host’s local time, not UTC', () => {
    vi.stubEnv('TZ', 'Europe/Warsaw'); // 12:03 UTC is 14:03 there (CEST)
    const v = sharing({ panelOpen: true, session: { ...sharing().session, guests } });
    renderWithDevice(<SharingPanel view={v} actions={actions()} />, { status: confirmed(), control: connected() });
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('Since 2:03 PM · relay · 240 ms');
  });

  it('the QR toggle keeps its name and says its state with aria-pressed', async () => {
    const { user } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={actions()} />, { status: confirmed(), control: connected() });
    const toggle = screen.getByRole('button', { name: 'Show QR code' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle);
    expect(screen.getByRole('button', { name: 'Show QR code' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('img', { name: 'QR code for the share link' })).toBeInTheDocument();
  });

  it('a password that cannot be copied says to show it first', async () => {
    const control = connected();
    const { user } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={actions()} />, { status: confirmed(), control });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(control.toast.showToast).toHaveBeenCalledWith('Could not copy. Show the password and copy it yourself.', 'warning', 6000, null, { live: 'polite' });
  });

  it('a shown password that cannot be copied says to select it', async () => {
    const control = connected();
    const { user } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={actions()} />, { status: confirmed(), control });
    await user.click(screen.getByRole('button', { name: 'Show password' }));
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy password' }));
    expect(control.toast.showToast).toHaveBeenCalledWith("Could not copy. Select the password and copy it yourself.", 'warning', 6000, null, { live: 'polite' });
  });

  it('a copy that fails is said politely', async () => {
    const control = connected();
    const { user } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true })} actions={actions()} />, { status: confirmed(), control });
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy link' }));
    expect(control.toast.showToast).toHaveBeenCalledWith('Could not copy. Select the text and copy it yourself.', 'warning', 6000, null, { live: 'polite' });
  });

  it('a re-pick of the audio input that fails says why, next to the picker', () => {
    const control = connected({ micError: 'Could not open the audio input.' });
    const v = sharing({ panelOpen: true, session: { ...sharing().session, audioLost: true } });
    renderWithDevice(<SharingPanel view={v} actions={actions()} />, { status: confirmed(), control });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not open the audio input.');
  });

  describe('Mute this tab', () => {
    it('is off by default, absent outside a share, and not gated by the volume lock', () => {
      const { rerender } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true, tabMuted: false })} actions={actions()} />, { status: confirmed(), control: connected() });
      const sw = screen.getByRole('switch', { name: 'Mute this tab' });
      expect(sw).toHaveAttribute('aria-checked', 'false');
      expect(sw).not.toHaveAttribute('aria-disabled');
      expect(screen.getByText('Only your computer goes quiet. Guests still hear the radio.')).toBeInTheDocument();
      rerender(<SharingPanel view={view()} actions={actions()} />);
      expect(screen.queryByRole('switch', { name: 'Mute this tab' })).toBeNull();
    });

    it('shows the controller\'s state and asks the controller to change it', async () => {
      const a = { ...actions(), setTabMuted: vi.fn() };
      const { user, rerender } = renderWithDevice(<SharingPanel view={sharing({ panelOpen: true, tabMuted: false })} actions={a} />, { status: confirmed(), control: connected() });
      await user.click(screen.getByRole('switch', { name: 'Mute this tab' }));
      expect(a.setTabMuted).toHaveBeenCalledWith(true);
      rerender(<SharingPanel view={sharing({ panelOpen: true, tabMuted: true })} actions={a} />);
      expect(screen.getByRole('switch', { name: 'Mute this tab' })).toHaveAttribute('aria-checked', 'true');
    });
  });
});
