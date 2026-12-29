/* Contract: the stick lost while a content page shows the dock.
 * The dock stays and says so: one alert per loss (keyed on error.at),
 * Reconnect in place (busy while reopening, called once), each refusal's
 * note, "Close panel" hides the dock until the next RUNNING. Focus never
 * lands on <body>: a control the loss removes hands it to Reconnect, a
 * reopen to the frequency field, a close or an unmount to #main-content.
 * The news nobody pressed for is heard once (useSdrNews). */
import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import sdrService from '@/sdr/SdrService';
import { SDR_STATUS } from '@/sdr/status';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';
import { makeDockHost } from '../../../../tests/unit/helpers/sdrDockHost';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider, useSdr } from '../SdrProvider/SdrProvider';
import { resetLostStore } from '../useReconnectLost';
import { resetDockState } from './dockState';
import SdrDock from './SdrDock';

const LOST = { code: 'lost', at: '2026-10-24T12:44:10.000Z', recordingSaved: false };
const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };

// RadioDock's rule, here for the test: live while RUNNING or
// STOPPING, lost while ERROR-lost or reopening after one, else no dock. It
// follows the session through useSdr, as RadioDock follows its selector.
function StatusFollower({ host }) {
  const { status, error } = useSdr();
  const state = status === SDR_STATUS.RUNNING || status === SDR_STATUS.STOPPING
    ? 'live'
    : (status === SDR_STATUS.ERROR && error?.code === 'lost') || status === SDR_STATUS.STARTING
      ? 'lost'
      : null;
  return state ? <SdrDock host={host} state={state} /> : null;
}

function renderDock(host) {
  return renderWithDevice(
    <>
      <main id="main-content"><p>Guide</p></main>
      <StatusFollower host={host} />
    </>,
    { wrapper: SdrProvider },
  );
}

describe('the SDR dock when the stick is lost', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo };
  beforeEach(() => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
  });
  afterEach(() => {
    act(() => eventBus.emit('sdrLevels', {}));
    Object.assign(sdrService, saved);
    sdrService.connecting = null;
    resetMedia();
    resetLostStore();
    resetDockState();
    vi.restoreAllMocks();
  });

  it('alerts once per loss: the same node across re-renders, a new one for a new loss', async () => {
    const { host } = makeDockHost();
    renderDock(host);
    const dock = () => screen.getByRole('complementary');
    const alert = within(dock()).getByRole('alert');
    expect(alert).toHaveTextContent('Receiver disconnected');
    expect(alert).toHaveTextContent('12:44:10 UTC');
    expect(alert).not.toHaveTextContent('recording');
    expect(within(dock()).getByRole('status')).toBeEmptyDOMElement();
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { ...LOST }));
    expect(within(dock()).getByRole('alert')).toBe(alert);
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { ...LOST, at: '2026-10-24T13:00:00.000Z', recordingSaved: true }));
    const next = within(dock()).getByRole('alert');
    expect(next).not.toBe(alert);
    expect(next).toHaveTextContent('The recording was saved up to that moment.');
  });

  it('Reconnect calls reconnectLost once, busy while the stick reopens', async () => {
    let release;
    const reconnect = vi.spyOn(sdrService, 'reconnectLost').mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const { host } = makeDockHost();
    const { user } = renderDock(host);
    const button = screen.getByRole('button', { name: 'Reconnect' });
    await user.click(button);
    expect(button).toHaveAttribute('aria-busy', 'true');
    await user.click(button);
    expect(reconnect).toHaveBeenCalledOnce();
    await act(async () => { release({ ok: false, reason: 'notPlugged' }); });
    expect(await screen.findByText('Plug the receiver back in, then press Reconnect.')).toBeInTheDocument();
    expect(document.activeElement).not.toBe(document.body);
    expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus();
  });

  it('a replug shows its note; nothing reconnects by itself', async () => {
    const reconnect = vi.spyOn(sdrService, 'reconnectLost');
    const listeners = {};
    Object.defineProperty(navigator, 'usb', {
      value: { addEventListener: (n, f) => { listeners[n] = f; }, removeEventListener: () => {} },
      configurable: true,
    });
    try {
      const { host } = makeDockHost();
      renderDock(host);
      await waitFor(() => expect(listeners.connect).toBeTypeOf('function'));
      act(() => listeners.connect({ device: { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000001' } }));
      expect(within(screen.getByRole('complementary')).getByRole('status')).toHaveTextContent('The receiver is plugged in again. Press Reconnect.');
      expect(reconnect).not.toHaveBeenCalled();
    } finally {
      delete navigator.usb;
    }
  });

  it('a reopen that lands puts focus on the dock\'s frequency field', async () => {
    vi.spyOn(sdrService, 'reconnectLost').mockImplementation(async () => {
      sdrService.setStatus(SDR_STATUS.STARTING, null);
      await Promise.resolve();
      sdrService.setStatus(SDR_STATUS.RUNNING, null);
      return { ok: true };
    });
    const { host } = makeDockHost();
    const { user } = renderDock(host);
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(within(screen.getByRole('complementary')).queryByRole('alert')).toBeNull());
    expect(screen.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveFocus();
  });

  it('a loss under a focused control hands focus to Reconnect', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const { host } = makeDockHost();
    renderDock(host);
    const field = screen.getByRole('spinbutton', { name: 'VFO A frequency' });
    act(() => field.focus());
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus());
  });

  it('a loss of a source without Reconnect hands focus to "Open the receiver"', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
    const driver = sdrService.driver;
    const caps = Object.freeze({ ...sdrService.capabilities, transport: 'file' });
    sdrService.driver = Object.freeze({ ...driver, transport: 'file', capabilitiesFor: () => caps, staticCapabilities: caps });
    try {
      const { host } = makeDockHost();
      renderDock(host);
      act(() => screen.getByRole('spinbutton', { name: 'VFO A frequency' }).focus());
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
      await waitFor(() => expect(screen.getByRole('link', { name: 'Open the receiver' })).toHaveFocus());
      expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    } finally {
      sdrService.driver = driver;
    }
  });

  it('Close panel hides the dock until the next RUNNING, focus to #main-content', async () => {
    const { host } = makeDockHost();
    const { user } = renderDock(host);
    await user.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.getElementById('main-content')).toHaveFocus();
    expect(host.setPresent).toHaveBeenLastCalledWith(false);
    // The same loss again (a settings snapshot) keeps it away.
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { ...LOST }));
    expect(screen.queryByRole('complementary')).toBeNull();
    act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
    expect(screen.getByRole('complementary')).toBeInTheDocument();
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { ...LOST, at: '2026-10-24T14:00:00.000Z' }));
    expect(screen.getByRole('complementary')).toBeInTheDocument();
  });

  it('the dock going away with focus inside (a Disconnect elsewhere) leaves focus on #main-content', async () => {
    const { host } = makeDockHost();
    renderDock(host);
    act(() => screen.getByRole('button', { name: 'Reconnect' }).focus());
    act(() => sdrService.setStatus(SDR_STATUS.IDLE, null));
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(document.getElementById('main-content')).toHaveFocus();
  });

  it('the rail says Disconnected in its name', () => {
    const { host } = makeDockHost({ collapsed: true });
    renderDock(host);
    expect(screen.getByTestId('sdr-dock-rail')).toHaveTextContent(/^.*Disconnected\. Last: VFO A/);
  });

  describe('phone', () => {
    beforeEach(() => setMedia({ [MOBILE_QUERY]: true }));

    it('the bar says it, with Reconnect and Close (48 px buttons)', async () => {
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      const bar = screen.getByRole('region', { name: 'Receiver' });
      expect(within(bar).getByRole('alert')).toHaveTextContent('Receiver disconnected');
      expect(within(bar).getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
      await user.click(within(bar).getByRole('button', { name: 'Close panel' }));
      expect(screen.queryByRole('region', { name: 'Receiver' })).toBeNull();
      expect(document.getElementById('main-content')).toHaveFocus();
    });

    // WCAG 1.4.10: the lost bar grows to hold its whole sentence,
    // so the page reserves the bar's MEASURED height (BottomBar spacer,
    // toasts, scroll padding read --radio-dock-bar-height), never 64 px.
    it('publishes the lost bar\'s height on <html> and takes it back when the bar goes', async () => {
      const root = document.documentElement;
      const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
        const h = this.getAttribute?.('data-sdr-dock-shape') === 'bar' ? 131.2 : 0;
        return { x: 0, y: 0, top: 0, left: 0, right: 320, bottom: h, width: 320, height: h, toJSON() {} };
      });
      Object.assign(sdrService, { error: { ...LOST, recordingSaved: true } });
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      await waitFor(() => expect(root.style.getPropertyValue('--radio-dock-bar-height')).toBe('132px'));
      await user.click(screen.getByRole('button', { name: 'Close panel' }));
      expect(root.style.getPropertyValue('--radio-dock-bar-height')).toBe('');
      spy.mockRestore();
    });

    it('the live bar publishes nothing (its 64 px is the CSS default)', () => {
      Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
      const { host } = makeDockHost();
      renderDock(host);
      expect(screen.getByRole('button', { name: /^Open the receiver panel/ })).toBeInTheDocument();
      expect(document.documentElement.style.getPropertyValue('--radio-dock-bar-height')).toBe('');
    });

    it('a loss closes an open sheet and focus goes to Reconnect', async () => {
      Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null });
      const { host } = makeDockHost();
      const { user } = renderDock(host);
      await user.click(screen.getByRole('button', { name: /^Open the receiver panel/ }));
      act(() => screen.getByRole('spinbutton', { name: 'VFO A frequency' }).focus());
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus());
      expect(screen.queryByRole('dialog', { name: 'Receiver' })).toBeNull();
    });
  });
});

describe('useSdrNews', () => {
  afterEach(() => {
    resetDockState();
    vi.restoreAllMocks();
  });
  const count = event => eventBus.listeners[event]?.length ?? 0;

  it('listens once per mount for each kind of news and stops on unmount', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    const before = ['sdrHfRecentred', 'sdrRecordingAutoStopped', 'sdrRecordingPlayError'].map(count);
    const { host } = makeDockHost();
    const view = renderDock(host);
    const during = ['sdrHfRecentred', 'sdrRecordingAutoStopped', 'sdrRecordingPlayError'].map(count);
    expect(during).toEqual(before.map(n => n + 1));
    view.unmount();
    expect(['sdrHfRecentred', 'sdrRecordingAutoStopped', 'sdrRecordingPlayError'].map(count)).toEqual(before);
  });

  it('toasts a recording that stopped by itself, on a content page', () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    const { host } = makeDockHost();
    const { control } = renderDock(host);
    act(() => eventBus.emit('sdrRecordingAutoStopped', 'time'));
    expect(control.toast.showToast).toHaveBeenCalled();
    act(() => eventBus.emit('sdrHfRecentred', { centerHz: 24000000 }));
    expect(control.toast.showToast).toHaveBeenCalledTimes(2);
  });
});
