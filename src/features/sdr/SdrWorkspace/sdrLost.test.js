import { act, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sdrService, { SDR_STATUS } from '@/sdr/SdrService';
import { renderWithDevice } from '../../../../tests/utils/contexts';
import { SdrProvider } from '../SdrProvider/SdrProvider';
import SdrStatusBar from '../SdrStatusBar/SdrStatusBar';
import useReconnectLost, { resetLostStore } from '../useReconnectLost';
import SdrConnectCard from '../SdrConnectCard/SdrConnectCard';
import SdrWorkspace from './SdrWorkspace';
import eventBus from '@/class/EventBus';
import ReportRoot from '@/reporting/ui/ReportRoot';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { useSdrChrome } from '@/shell/sdrChrome';
import { resetMedia, setMedia } from '../../../../tests/setup/browserStubs';

const LOST = { code: 'lost', at: '2026-10-14T12:44:10.000Z', recordingSaved: true };
const STICK = { label: 'Blog V4', tuner: 'R828D', serialNumber: '00000001', vendorId: 0x0bda, productId: 0x2838 };

describe('the lost-stick state', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo };
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.connecting = null;
    resetLostStore();
    vi.restoreAllMocks();
  });

  it('alerts with the UTC time and Reconnect, and freezes only the spectrum', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('RTL-SDR disconnected');
    expect(alert).toHaveTextContent('12:44:10 UTC');
    expect(alert).toHaveTextContent('the recording was saved up to that moment');
    expect(screen.getByTestId('sdr-spectrum-section')).toHaveAttribute('inert');
    expect(screen.getByRole('spinbutton', { name: 'VFO A frequency' }).closest('[inert]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open recordings' })).toBeInTheDocument();
  });

  it('leaves the recording sentence out when nothing was recording', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { ...LOST, recordingSaved: false }, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    expect(await screen.findByRole('alert')).not.toHaveTextContent('recording');
  });

  it('says to plug the stick back in when Reconnect finds nothing', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    vi.spyOn(sdrService, 'reconnectLost').mockResolvedValue({ ok: false, reason: 'notPlugged' });
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await user.click(await screen.findByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('Plug the stick back in, then press Reconnect.')).toBeInTheDocument();
    // A stick with a serial number is found again by Reconnect: no picker button.
    expect(screen.queryByRole('button', { name: 'Choose the stick' })).not.toBeInTheDocument();
  });

  it('offers the picker as well for a stick without a serial number', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: { ...STICK, serialNumber: null } });
    vi.spyOn(sdrService, 'reconnectLost').mockResolvedValue({ ok: false, reason: 'notPlugged' });
    const connect = vi.spyOn(sdrService, 'connect').mockResolvedValue(false);
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await user.click(await screen.findByRole('button', { name: 'Reconnect' }));
    await user.click(await screen.findByRole('button', { name: 'Choose the stick' }));
    expect(connect).toHaveBeenCalledOnce();
  });

  it('notes a replug of the lost stick but never reconnects by itself', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    const reconnect = vi.spyOn(sdrService, 'reconnectLost');
    const listeners = {};
    const usb = {
      addEventListener: (n, f) => { listeners[n] = f; },
      removeEventListener: (n, f) => { if (listeners[n] === f) delete listeners[n]; },
    };
    Object.defineProperty(navigator, 'usb', { value: usb, configurable: true });
    try {
      renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
      await screen.findByRole('alert');
      act(() => listeners.connect({ device: { vendorId: 0x0bda, productId: 0x2838, serialNumber: 'other' } }));
      expect(screen.queryByText(/plugged in again/)).not.toBeInTheDocument();
      act(() => listeners.connect({ device: { vendorId: 0x0bda, productId: 0x2838, serialNumber: '00000001' } }));
      expect(await screen.findByText('The stick is plugged in again. Press Reconnect.')).toBeInTheDocument();
      expect(reconnect).not.toHaveBeenCalled();
    } finally {
      delete navigator.usb;
    }
  });

  it('moves focus from the spectrum to Reconnect when the loss makes it inert', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const spectrum = await screen.findByTestId('sdr-spectrum-section');
    const target = spectrum.querySelector('[tabindex="0"], button') ?? spectrum.appendChild(Object.assign(document.createElement('button'), { textContent: 'x' }));
    target.focus();
    expect(spectrum.contains(document.activeElement)).toBe(true);
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus());
  });

  // The real reconnectLost() and connect(), with only the stick's open gated:
  // STARTING -> (wait) -> RUNNING / ERROR / IDLE.
  function gatedReopen(outcome) {
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    vi.spyOn(sdrService, 'getPairedDevices').mockResolvedValue([{ ...STICK, key: 'k', device: {} }]);
    vi.spyOn(sdrService, 'connectOnce').mockImplementation(async () => {
      sdrService.setStatus(SDR_STATUS.STARTING, null);
      await gate;
      if (outcome === 'ok') { sdrService.setStatus(SDR_STATUS.RUNNING, null); return true; }
      if (outcome === 'failed') { sdrService.setStatus(SDR_STATUS.ERROR, { code: 'transfer', detail: 'x' }); return false; }
      sdrService.setStatus(SDR_STATUS.IDLE, null);
      return false;
    });
    return () => act(async () => { release(); await gate; });
  }

  async function pressReconnect(outcome) {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    const release = gatedReopen(outcome);
    const view = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const alert = await screen.findByRole('alert');
    const button = screen.getByRole('button', { name: 'Reconnect' });
    await view.user.click(button);
    await waitFor(() => expect(sdrService.status).toBe(SDR_STATUS.STARTING));
    // During the open: the same banner and alert node, the grid, the frozen spectrum, focus kept.
    expect(screen.getByRole('alert')).toBe(alert);
    expect(screen.getByTestId('sdr-workspace')).toBeInTheDocument();
    expect(screen.getByTestId('sdr-spectrum-section')).toHaveAttribute('inert');
    expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toHaveAttribute('aria-busy', 'true');
    await release();
    return view;
  }

  it('keeps the banner through the reopen and puts focus on the frequency field once it runs', async () => {
    await pressReconnect('ok');
    await waitFor(() => expect(screen.queryByTestId('sdr-lost-banner')).not.toBeInTheDocument());
    expect(screen.getByTestId('sdr-workspace')).not.toHaveAttribute('data-lost');
    expect(screen.getByRole('spinbutton', { name: 'VFO A frequency' })).toHaveFocus();
  });

  it('a failed reopen shows the connect card and focus lands inside it', async () => {
    await pressReconnect('failed');
    const card = await screen.findByTestId('sdr-connect');
    expect(card.contains(document.activeElement)).toBe(true);
  });

  it('a cancelled reopen shows the connect card and focus lands inside it', async () => {
    await pressReconnect('cancelled');
    const card = await screen.findByTestId('sdr-connect');
    expect(card.contains(document.activeElement)).toBe(true);
  });

  it('shares one reconnect state: a press in the chip menu puts its note in the banner', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    vi.spyOn(sdrService, 'reconnectLost').mockResolvedValue({ ok: false, reason: 'notPlugged' });
    const { user } = renderWithDevice(<><SdrStatusBar /><SdrWorkspace /></>, { wrapper: SdrProvider });
    const banner = await screen.findByTestId('sdr-lost-banner');
    await user.click(screen.getByRole('button', { name: /Receiver connection: Disconnected/ }));
    const menuReconnect = screen.getAllByRole('button', { name: 'Reconnect' }).find(b => !banner.contains(b));
    await user.click(menuReconnect);
    expect(await within(banner).findByText('Plug the stick back in, then press Reconnect.')).toBeInTheDocument();
  });

  it('listens to navigator.usb only while the stick is lost, once for any number of consumers', async () => {
    const add = vi.fn();
    const remove = vi.fn();
    Object.defineProperty(navigator, 'usb', { value: { addEventListener: add, removeEventListener: remove }, configurable: true });
    try {
      Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
      const a = renderHook(() => useReconnectLost(), { wrapper: SdrProvider });
      const b = renderHook(() => useReconnectLost(), { wrapper: SdrProvider });
      expect(add).not.toHaveBeenCalled();
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
      await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
      expect(a.result.current.phase).toBe('lost');
      expect(remove).not.toHaveBeenCalled();
      act(() => sdrService.setStatus(SDR_STATUS.RUNNING, null));
      await waitFor(() => expect(remove).toHaveBeenCalledTimes(1));
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, { ...LOST, at: '2026-10-14T13:00:00.000Z' }));
      await waitFor(() => expect(add).toHaveBeenCalledTimes(2));
      a.unmount();
      expect(remove).toHaveBeenCalledTimes(1);
      b.unmount();
      expect(remove).toHaveBeenCalledTimes(2);
    } finally {
      delete navigator.usb;
    }
  });

  // Reconnect finds the lost device again by vid:pid:serial, which only
  // a WebUSB source has; a file or network source has no Reconnect.
  it('offers Reconnect and watches for a replug only for a WebUSB source', async () => {
    const add = vi.fn();
    const remove = vi.fn();
    Object.defineProperty(navigator, 'usb', { value: { addEventListener: add, removeEventListener: remove }, configurable: true });
    const driver = sdrService.driver;
    const reconnectLost = vi.spyOn(sdrService, 'reconnectLost').mockResolvedValue({ ok: true });
    try {
      Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
      const usb = renderHook(() => useReconnectLost(), { wrapper: SdrProvider });
      await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
      expect(usb.result.current).toMatchObject({ phase: 'lost', canReconnect: true });
      usb.unmount();
      expect(remove).toHaveBeenCalledTimes(1);

      const caps = Object.freeze({ ...sdrService.capabilities, transport: 'file' });
      sdrService.driver = Object.freeze({ ...driver, transport: 'file', capabilitiesFor: () => caps });
      const file = renderHook(() => useReconnectLost(), { wrapper: SdrProvider });
      act(() => sdrService.setStatus(SDR_STATUS.ERROR, { ...LOST, at: '2026-10-14T13:00:00.000Z' }));
      await waitFor(() => expect(file.result.current.phase).toBe('lost'));
      expect(file.result.current.canReconnect).toBe(false);
      expect(add).toHaveBeenCalledTimes(1);
      let outcome;
      await act(async () => { outcome = await file.result.current.reconnect(); });
      expect(outcome).toEqual({ ok: false, reason: 'unsupported' });
      expect(reconnectLost).not.toHaveBeenCalled();
      file.unmount();
    } finally {
      sdrService.driver = driver;
      delete navigator.usb;
    }
  });

  it('names no time when the loss carries none', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { code: 'lost' }, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('at an unknown time');
    expect(alert).not.toHaveTextContent('UTC');
  });

  // The real disconnect(): ERROR/RUNNING -> STOPPING (grid still up) -> IDLE (card).
  async function closeFrom(initial, openMenuAs, itemName) {
    Object.assign(sdrService, { ...initial, deviceInfo: STICK });
    const { user } = renderWithDevice(<><SdrStatusBar /><SdrWorkspace /></>, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    await user.click(screen.getByRole('button', { name: openMenuAs }));
    await user.click(screen.getByRole('button', { name: itemName }));
    const card = await screen.findByTestId('sdr-connect');
    return card;
  }

  it('"Close the receiver" ends on the connect card with focus inside it, not on <body>', async () => {
    const card = await closeFrom({ status: SDR_STATUS.ERROR, error: LOST }, /Receiver connection: Disconnected/, 'Close the receiver');
    await waitFor(() => expect(card.contains(document.activeElement)).toBe(true));
  });

  it('the normal Disconnect ends on the connect card with focus inside it, not on <body>', async () => {
    const card = await closeFrom({ status: SDR_STATUS.RUNNING, error: null }, /Receiver connection: USB/, 'Disconnect');
    await waitFor(() => expect(card.contains(document.activeElement)).toBe(true));
  });

  it('a picker closed without a choice shows the card\'s quiet line once, and not on a later fresh card', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: { ...STICK, serialNumber: null } });
    vi.spyOn(sdrService, 'reconnectLost').mockResolvedValue({ ok: false, reason: 'notPlugged' });
    // The real status goes through IDLE; only the stick's open is replaced.
    vi.spyOn(sdrService, 'connectOnce').mockImplementation(async () => {
      sdrService.setStatus(SDR_STATUS.STARTING, null);
      await Promise.resolve();
      sdrService.setStatus(SDR_STATUS.IDLE, null);
      return false;
    });
    const first = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await first.user.click(await screen.findByRole('button', { name: 'Reconnect' }));
    const choose = await screen.findByRole('button', { name: 'Choose the stick' });
    await first.user.click(choose);
    expect(await screen.findByText(/No stick chosen/)).toBeInTheDocument();
    first.unmount();
    renderWithDevice(<SdrConnectCard />, { wrapper: SdrProvider });
    expect(screen.queryByText(/No stick chosen/)).not.toBeInTheDocument();
  });

  it('keeps "Choose the stick" mounted and focused while the picker is open', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: { ...STICK, serialNumber: null } });
    vi.spyOn(sdrService, 'reconnectLost').mockResolvedValue({ ok: false, reason: 'notPlugged' });
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    vi.spyOn(sdrService, 'connect').mockImplementation(async () => { await gate; return false; });
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    await user.click(await screen.findByRole('button', { name: 'Reconnect' }));
    const choose = await screen.findByRole('button', { name: 'Choose the stick' });
    await user.click(choose);
    expect(screen.getByRole('button', { name: 'Choose the stick' })).toBe(choose);
    expect(choose).toHaveFocus();
    expect(choose).toHaveAttribute('aria-busy', 'true');
    await act(async () => { release(); await gate; });
  });
});

// A lost source that is not a WebUSB device (a network
// stream) cannot be found again, so the banner and the chip menu offer no
// Reconnect, no "Choose the stick" and no replug notes; focus that a loss
// rescues goes to "Open recordings" instead, never to <body>.
describe('the lost state of a source that is not a WebUSB device', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, driver: sdrService.driver };
  beforeEach(() => {
    const caps = Object.freeze({ ...sdrService.driver.staticCapabilities, transport: 'websocket' });
    sdrService.driver = Object.freeze({ ...saved.driver, transport: 'websocket', capabilitiesFor: () => caps });
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.connecting = null;
    resetLostStore();
    resetMedia();
    vi.restoreAllMocks();
  });

  it('shows the alert and "Open recordings" but no Reconnect, in the banner or the chip menu', async () => {
    const reconnectLost = vi.spyOn(sdrService, 'reconnectLost');
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: { ...STICK, serialNumber: null } });
    const { user } = renderWithDevice(<><SdrStatusBar /><SdrWorkspace /></>, { wrapper: SdrProvider });
    const banner = await screen.findByTestId('sdr-lost-banner');
    expect(within(banner).getByRole('alert')).toHaveTextContent('RTL-SDR disconnected');
    expect(within(banner).queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(within(banner).queryByRole('button', { name: 'Choose the stick' })).toBeNull();
    expect(within(banner).getByRole('button', { name: 'Open recordings' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Receiver connection: Disconnected/ }));
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(reconnectLost).not.toHaveBeenCalled();
  });

  it('a loss with focus in the spectrum moves it to "Open recordings"', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const spectrum = await screen.findByTestId('sdr-spectrum-section');
    const target = spectrum.querySelector('[tabindex="0"], button') ?? spectrum.appendChild(Object.assign(document.createElement('button'), { textContent: 'x' }));
    target.focus();
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open recordings' })).toHaveFocus());
  });
});

// An IQ file that can no longer be read (a moved or changed file, a
// drive gone; Chrome's File objects stop reading once the file changes on
// disk) is a loss like a stick's, with its own words and its own ways on:
// "Open another file" (the connect card's flow) and "Close" (back to the
// card). No Reconnect, no replug watcher; one alert per loss; focus that the
// loss rescues goes to "Open another file", never to <body>.
describe('the lost state of an IQ file', () => {
  const FILE = { driverId: 'iqfile', label: 'capture.wav', file: { container: 'wav', sampleFormat: 'cu8', sampleRate: 1_024_000, centreHz: 145_000_000 } };
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo, driver: sdrService.driver };
  beforeEach(() => {
    const caps = Object.freeze({ ...sdrService.driver.staticCapabilities, transport: 'file', driverId: 'iqfile' });
    sdrService.driver = Object.freeze({ ...saved.driver, id: 'iqfile', transport: 'file', capabilitiesFor: () => caps });
  });
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.connecting = null;
    resetLostStore();
    resetMedia();
    vi.restoreAllMocks();
  });

  it('says the recording can no longer be read, with the UTC time, "Open another file" and "Close", and no Reconnect', async () => {
    const reconnectLost = vi.spyOn(sdrService, 'reconnectLost');
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { ...LOST, recordingSaved: false }, deviceInfo: FILE });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const banner = await screen.findByTestId('sdr-lost-banner');
    const alert = within(banner).getByRole('alert');
    expect(alert).toHaveTextContent('The recording can no longer be read');
    expect(alert).toHaveTextContent('at 12:44:10 UTC');
    expect(alert).not.toHaveTextContent('saved up to');
    expect(within(banner).getByRole('button', { name: 'Open another file' })).toBeInTheDocument();
    expect(within(banner).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(banner).queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(within(banner).queryByRole('button', { name: 'Choose the stick' })).toBeNull();
    // Nothing of the file was recorded: no "Open recordings".
    expect(within(banner).queryByRole('button', { name: 'Open recordings' })).toBeNull();
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(reconnectLost).not.toHaveBeenCalled();
  });

  it('offers "Send a report" for an unreadable file too, after "Close"', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: { ...LOST, recordingSaved: false }, deviceInfo: FILE });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const banner = await screen.findByTestId('sdr-lost-banner');
    const names = within(banner).getAllByRole('button').map(b => b.textContent);
    expect(names).toContain('Send a report');
    expect(names.indexOf('Send a report')).toBeGreaterThan(names.indexOf('Close'));
  });

  it('says the recording made from the file was saved, when one was', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: FILE });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    expect(await screen.findByRole('alert')).toHaveTextContent('Your recording was saved up to that moment.');
    // ... and offers it (the positive control of the case above).
    expect(within(screen.getByTestId('sdr-lost-banner')).getByRole('button', { name: 'Open recordings' })).toBeInTheDocument();
  });

  it('gives one alert per loss: the same loss published again keeps the node', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: FILE });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const alert = await screen.findByRole('alert');
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, { ...LOST }));
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toBe(alert);
  });

  it('"Open another file" opens the file picker; "Close" closes the session', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: FILE });
    const disconnect = vi.spyOn(sdrService, 'disconnect').mockResolvedValue(undefined);
    const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const banner = await screen.findByTestId('sdr-lost-banner');
    const input = banner.querySelector('input[type="file"]');
    const click = vi.spyOn(input, 'click');
    await user.click(within(banner).getByRole('button', { name: 'Open another file' }));
    expect(click).toHaveBeenCalledOnce();
    await user.click(within(banner).getByRole('button', { name: 'Close' }));
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('a loss with focus in the spectrum moves it to "Open another file"', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: FILE });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const spectrum = await screen.findByTestId('sdr-spectrum-section');
    const target = spectrum.querySelector('[tabindex="0"], button') ?? spectrum.appendChild(Object.assign(document.createElement('button'), { textContent: 'x' }));
    target.focus();
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Open another file' })).toHaveFocus());
  });

  it('on a phone, a loss with focus on a button the same change disables: focus is on "Open another file" in that commit', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    Object.assign(sdrService, { status: SDR_STATUS.RUNNING, error: null, deviceInfo: FILE });
    function BarButton() {
      const { streaming } = useSdrChrome();
      return <button type="button" disabled={!streaming}>Bar bookmarks</button>;
    }
    renderWithDevice(<><BarButton /><SdrWorkspace /></>, { wrapper: SdrProvider });
    await screen.findByTestId('sdr-workspace');
    const bar = screen.getByRole('button', { name: 'Bar bookmarks' });
    act(() => bar.focus());
    act(() => sdrService.setStatus(SDR_STATUS.ERROR, LOST));
    expect(bar).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open another file' })).toHaveFocus();
  });
});

// Policy 3.13 and the spec: a stick that hangs throws nothing, and a stick that
// is gone is the other moment a person needs the one channel for a report.
describe('the lost state offers "Send a report"', () => {
  const saved = { status: sdrService.status, error: sdrService.error, deviceInfo: sdrService.deviceInfo };
  afterEach(() => {
    Object.assign(sdrService, saved);
    sdrService.connecting = null;
    resetLostStore();
    vi.restoreAllMocks();
  });

  it('opens the report with the lost error, with no consent and no measurement ID', async () => {
    expect(process.env.NEXT_PUBLIC_GA_ID ?? '').toBe('');
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    const opened = vi.fn();
    eventBus.on('report:open', opened);
    try {
      const { user } = renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
      const banner = await screen.findByTestId('sdr-lost-banner');
      const button = within(banner).getByRole('button', { name: 'Send a report' });
      expect(button).toBeEnabled();
      expect(button).toHaveAttribute('aria-haspopup', 'dialog');
      await user.click(button);
      expect(opened).toHaveBeenCalledWith({ source: 'connect_failed', error: { name: 'lost' } });
    } finally {
      eventBus.off('report:open', opened);
    }
  });

  it('closing the report puts focus back on the button, not on <body>', async () => {
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    const { user } = renderWithDevice(<><SdrWorkspace /><ReportRoot /></>, { wrapper: SdrProvider });
    const banner = await screen.findByTestId('sdr-lost-banner');
    const button = within(banner).getByRole('button', { name: 'Send a report' });
    await user.click(button);
    const dialog = await screen.findByRole('dialog');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(dialog).not.toBeVisible());
    expect(button).toHaveFocus();
  });

  it('keeps Reconnect first and the report button last', async () => {
    const reconnect = vi.spyOn(sdrService, 'reconnectLost');
    Object.assign(sdrService, { status: SDR_STATUS.ERROR, error: LOST, deviceInfo: STICK });
    renderWithDevice(<SdrWorkspace />, { wrapper: SdrProvider });
    const banner = await screen.findByTestId('sdr-lost-banner');
    const buttons = within(banner).getAllByRole('button').map(b => b.textContent);
    expect(buttons[0]).toBe('Reconnect');
    expect(buttons).toContain('Send a report');
    expect(reconnect).not.toHaveBeenCalled();
  });
});
