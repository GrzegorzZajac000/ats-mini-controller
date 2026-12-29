import { act, render, renderHook, screen, within } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import useInertOthers from '@/hooks/useInertOthers';
import { getDeviceIdentity, resetDeviceIdentity, subscribeDeviceIdentity } from '@/shell/deviceIdentityStore';
import { useMorePanels } from '@/shell/morePanelsStore';
import { setMedia } from '../../../tests/setup/browserStubs';
import { DeviceContexts, makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import ControllerView from './ControllerView/ControllerView';
import { formatFrequency, frequencyText } from './format';
import { PanelsProvider, useOpenPanel, usePanelActions } from './panels/PanelsContext';
import SidePanel from './panels/SidePanel/SidePanel';
import StatusBar from './StatusBar/StatusBar';
import { closeView, openView, readView, viewFromHash } from './viewStore';

const MOBILE = '(max-width: 639.98px)';

// ControllerView mounts the overlays (next/dynamic dialogs) and the EiBi
// schedule (IndexedDB, a download): neither matters to the layout tests here.
vi.mock('@/features/overlays/NextOverlays', () => ({ default: () => null }));
const { eibi } = vi.hoisted(() => ({
  eibi: { stations: [], meta: null, refreshing: false, refreshPhase: null, refreshPct: 0, error: null, refresh: () => {} },
}));
vi.mock('@/hooks/useEibi', () => ({ default: () => eibi }));
// The RTL-SDR workspace is a lazy chunk with an engine behind it: a device
// with its own dashboard gets a stand-in, enough to see what ControllerView
// runs round it.
vi.mock('./sectionRegistry', async importOriginal => ({
  ...(await importOriginal()),
  getDashboardComponent: key => (key ? function Dashboard() { return <div data-testid={`dashboard-${key}`} />; } : null),
}));

describe('format', () => {
  it('shows FM in MHz and everything else in kHz, grouped', () => {
    expect(formatFrequency(103900000, 'FM')).toEqual({ value: '103.90', unit: 'MHz' });
    expect(formatFrequency(9580000, 'AM')).toEqual({ value: '9\u202f580.000', unit: 'kHz' });
    expect(formatFrequency(7074500, 'USB')).toEqual({ value: '7\u202f074.500', unit: 'kHz' });
    expect(formatFrequency(undefined, 'AM')).toEqual({ value: '—', unit: '' });
    expect(frequencyText(999000, 'AM')).toBe('999.000 kHz');
  });
});

describe('viewStore', () => {
  afterEach(() => window.history.replaceState(null, '', '/en'));
  const popped = () => act(() => new Promise(resolve => window.addEventListener('popstate', () => resolve(), { once: true })));

  it('reads the view from the hash, defaulting to radio', () => {
    expect(viewFromHash('#tune')).toBe('tune');
    expect(viewFromHash('#nonsense')).toBe('radio');
    expect(viewFromHash('')).toBe('radio');
  });

  it('opening a sheet from the Radio view adds one history entry, and Back closes it', async () => {
    // A Back in an earlier test leaves a forward entry, which the push below
    // would replace: start from a fresh entry, so the count means something.
    window.history.pushState(null, '', '/en');
    const before = window.history.length;
    act(() => openView('memory'));
    expect(window.location.hash).toBe('#memory');
    expect(readView()).toBe('memory');
    expect(window.history.length).toBe(before + 1);
    const back = popped();
    window.history.back();
    await back;
    expect(readView()).toBe('radio');
  });

  it('switching to another sheet replaces the entry', () => {
    act(() => openView('tune'));
    const length = window.history.length;
    act(() => openView('stations'));
    expect(readView()).toBe('stations');
    expect(window.history.length).toBe(length);
  });

  it('closing a sheet the app opened goes back to the entry before it', async () => {
    act(() => openView('tune'));
    const back = popped();
    act(() => closeView());
    await back;
    expect(window.location.hash).toBe('');
    expect(readView()).toBe('radio');
  });

  it('closing a sheet opened by a link or a reload only clears the hash', () => {
    window.history.replaceState(null, '', '/en#memory');
    const length = window.history.length;
    act(() => closeView());
    expect(window.location.hash).toBe('');
    expect(readView()).toBe('radio');
    expect(window.history.length).toBe(length);
  });
});

describe('PanelsContext', () => {
  const wrapper = ({ children }) => <PanelsProvider available={['propagation', 'logbook']}>{children}</PanelsProvider>;

  it('keeps at most one panel open and ignores panels the device lacks', () => {
    const { result } = renderHook(() => ({ current: useOpenPanel(), ...usePanelActions() }), { wrapper });
    act(() => result.current.open('propagation'));
    expect(result.current.current).toBe('propagation');
    act(() => result.current.toggle('logbook'));
    expect(result.current.current).toBe('logbook');
    act(() => result.current.open('audio'));
    expect(result.current.current).toBe('logbook');
    act(() => result.current.toggle('logbook'));
    expect(result.current.current).toBeNull();
  });

  it('runs a panel\'s onOpen inside open(), once per opening', () => {
    const onOpen = vi.fn();
    const { result } = renderHook(() => ({ current: useOpenPanel(), ...usePanelActions() }), { wrapper });
    act(() => { result.current.registerOnOpen('propagation', onOpen); });
    act(() => result.current.open('propagation'));
    act(() => result.current.open('propagation'));
    expect(onOpen).toHaveBeenCalledTimes(1);
    act(() => result.current.close());
    act(() => result.current.open('propagation'));
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('opens from EventBus panel:open', () => {
    const { result } = renderHook(() => useOpenPanel(), { wrapper });
    act(() => eventBus.emit('panel:open', 'logbook'));
    expect(result.current).toBe('logbook');
  });
});

describe('useInertOthers', () => {
  function Harness({ active }) {
    const ref = useRef(null);
    useInertOthers(ref, active);
    return (
      <div>
        <header data-testid="header">h</header>
        <section><p data-testid="sibling">s</p><div data-testid="scrim" data-inert-exempt="" /><div ref={ref} data-testid="panel">panel</div></section>
      </div>
    );
  }

  it('makes everything outside the element inert, and restores it', () => {
    const { rerender } = render(<Harness active={false} />);
    expect(screen.getByTestId('header')).not.toHaveAttribute('inert');
    rerender(<Harness active />);
    expect(screen.getByTestId('header')).toHaveAttribute('inert');
    expect(screen.getByTestId('sibling')).toHaveAttribute('inert');
    expect(screen.getByTestId('panel')).not.toHaveAttribute('inert');
    // The sheet's scrim must still take the click that closes the sheet.
    expect(screen.getByTestId('scrim')).not.toHaveAttribute('inert');
    rerender(<Harness active={false} />);
    expect(screen.getByTestId('sibling')).not.toHaveAttribute('inert');
  });
});

describe('SidePanel', () => {
  function Harness() {
    const { toggle } = usePanelActions();
    return (
      <>
        <button type="button" aria-expanded="false" onClick={() => toggle('logbook')}>Logbook toggle</button>
        <SidePanel id="logbook" title="Logbook"><button type="button">inside</button></SidePanel>
      </>
    );
  }
  const renderPanel = () => renderWithIntl(<PanelsProvider available={['logbook']}><Harness /></PanelsProvider>);

  it('desktop: a named complementary region, hidden (but mounted) while closed', async () => {
    const { user } = renderPanel();
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getByText('inside')).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Logbook toggle' }));
    const region = screen.getByRole('complementary', { name: 'Logbook' });
    expect(region).not.toHaveAttribute('aria-modal');
    await user.click(within(region).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('complementary')).toBeNull();
  });

  it('mobile: a modal dialog; Escape inside closes it', async () => {
    setMedia({ [MOBILE]: true });
    const { user } = renderPanel();
    await user.click(screen.getByRole('button', { name: 'Logbook toggle' }));
    const dialog = screen.getByRole('dialog', { name: 'Logbook' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    within(dialog).getByRole('button', { name: 'inside' }).focus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('StatusBar', () => {
  const frame = { frequencyHz: 9580000, mode: 'AM', bandName: '31M', rssi: 42, snr: 18, voltage: '4.02' };
  const withPanels = ({ children }) => <PanelsProvider available={['propagation', 'audio', 'logbook', 'terminal']}>{children}</PanelsProvider>;

  it('connected: transport, frequency, mode, band and readings; not a live region', () => {
    renderWithDevice(<StatusBar />, {
      status: makeDeviceStatus({ version: 238, deviceStatus: frame }),
      control: makeDeviceControl({ serial: { connected: true, transport: 'usb', baudRate: 115200 } }),
      wrapper: withPanels,
    });
    const bar = screen.getByRole('region', { name: 'Radio status' });
    expect(bar).toHaveTextContent('USB · 115200');
    expect(bar).toHaveTextContent(/Frequency 9\s580\.000 kHz/);
    expect(within(bar).getByText('AM')).toBeInTheDocument();
    expect(within(bar).getByText('31M')).toBeInTheDocument();
    expect(within(bar).getByText('42 dBµV')).toBeInTheDocument();
    expect(bar.querySelector('[aria-live], [role="status"]')).toBeNull();
  });

  it('disconnected: says so and shows no stale reading', () => {
    renderWithDevice(<StatusBar />, {
      status: makeDeviceStatus({ deviceStatus: frame }),
      control: makeDeviceControl(),
      wrapper: withPanels,
    });
    const bar = screen.getByRole('region', { name: 'Radio status' });
    expect(bar).toHaveTextContent('Not connected');
    expect(bar).not.toHaveTextContent('580');
  });

  it('panel toggles report and change which panel is open', async () => {
    const { user } = renderWithDevice(<StatusBar />, { wrapper: withPanels });
    const group = screen.getByRole('group', { name: 'Panels' });
    const logbook = within(group).getByRole('button', { name: 'Logbook' });
    expect(logbook).toHaveAttribute('aria-controls', 'side-panel-logbook');
    await user.click(logbook);
    expect(logbook).toHaveAttribute('aria-expanded', 'true');
    await user.click(within(group).getByRole('button', { name: 'Audio' }));
    expect(logbook).toHaveAttribute('aria-expanded', 'false');
  });

  it('the terminal is a Radio tools item, not a panel toggle, and works without a radio', async () => {
    const Open = () => <span data-testid="open">{useOpenPanel() ?? 'none'}</span>;
    const { user } = renderWithDevice(<><StatusBar /><Open /></>, { wrapper: withPanels });
    const group = screen.getByRole('group', { name: 'Panels' });
    expect(within(group).queryByRole('button', { name: 'Terminal' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Radio tools' }));
    const terminal = screen.getByRole('button', { name: /^Terminal/ });
    expect(terminal).not.toBeDisabled();
    await user.click(terminal);
    expect(screen.getByTestId('open')).toHaveTextContent('terminal');
  });
});

describe('phone sheets in the controller', () => {
  const FRAME_241 = { version: 241, frequencyHz: 103900000, frequency: 10390, mode: 'FM', bandName: 'VHF', stepIdx: '100k', bandwidthIdx: 'Auto', agcIdx: 0, volume: 35, rssi: 42, snr: 24, bandCal: 0, voltage: '4.05', tuningCapacitor: 0 };
  const radio = connected => ({
    status: makeDeviceStatus({ version: 241, deviceStatus: FRAME_241 }),
    control: makeDeviceControl({ serial: { connected } }),
  });
  afterEach(() => { window.history.replaceState(null, '', '/en'); resetDeviceIdentity(); });

  it('the Tune sheet holds the Tune card; the Memory sheet the memory list', () => {
    setMedia({ [MOBILE]: true });
    renderWithDevice(<ControllerView />, radio(true));
    act(() => openView('tune'));
    expect(within(screen.getByRole('dialog', { name: 'Tune' })).getByRole('textbox', { name: 'Frequency' })).toBeInTheDocument();
    act(() => openView('memory'));
    expect(within(screen.getByRole('dialog', { name: 'Memory' })).getByRole('list', { name: 'Memory slots' })).toBeInTheDocument();
  });

  it('losing the radio closes the sheet and clears the hash', () => {
    setMedia({ [MOBILE]: true });
    window.history.replaceState(null, '', '/en#memory');
    const { rerender } = renderWithDevice(<ControllerView />, radio(true));
    expect(screen.getByRole('dialog', { name: 'Memory' })).toBeInTheDocument();
    rerender(<DeviceContexts {...radio(false)}><ControllerView /></DeviceContexts>);
    expect(screen.queryByRole('dialog', { name: 'Memory' })).toBeNull();
    expect(window.location.hash).toBe('');
  });

  it('a sheet asked for without a radio (a hash typed or linked) is dropped, not saved for later', () => {
    setMedia({ [MOBILE]: true });
    renderWithDevice(<ControllerView />, radio(false));
    act(() => {
      window.history.replaceState(null, '', '/en#memory');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(window.location.hash).toBe('');
  });

  it('Berndt has no memory list: the controller says so, and a #memory link opens nothing', async () => {
    setMedia({ [MOBILE]: true });
    // The store listens once someone reads it (the BottomBar, on a real page).
    subscribeDeviceIdentity(() => {});
    renderWithDevice(<ControllerView />, {
      status: makeDeviceStatus({ deviceId: 'berndt', deviceStatus: FRAME_241 }),
      control: makeDeviceControl({ serial: { connected: true } }),
    });
    expect(getDeviceIdentity().sheets).toEqual(['tune']);
    // Closed through Back over the entry openView added: wait for popstate
    // (a fixed wait let a late one land in the next test under load).
    const back = act(() => new Promise(resolve => window.addEventListener('popstate', () => resolve(), { once: true })));
    act(() => openView('memory'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await back;
    expect(window.location.hash).toBe('');
  });

  it('without a radio a phone shows the Connect card and no "connect first" view', () => {
    setMedia({ [MOBILE]: true });
    window.history.replaceState(null, '', '/en#stations');
    renderWithDevice(<ControllerView />, radio(false));
    expect(screen.getByRole('region', { name: 'Connect your ATS Mini' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Connect the radio first' })).toBeNull();
  });
});

// The ATS hooks (More tiles, published sheets, sheet auto-close,
// condensed chrome) read the ATS port, which is never open for the stick:
// round a device's own dashboard they would close every SDR sheet at once.
describe('a device with its own dashboard (RTL-SDR)', () => {
  const sdr = () => ({ status: makeDeviceStatus({ deviceId: 'rtlsdr' }), control: makeDeviceControl() });
  afterEach(() => { window.history.replaceState(null, '', '/en'); resetDeviceIdentity(); });

  it('renders its dashboard and registers no ATS More tiles', () => {
    let tiles = null;
    function Tiles() { tiles = useMorePanels(); return null; }
    renderWithDevice(<><ControllerView /><Tiles /></>, sdr());
    expect(screen.getByTestId('dashboard-sdr')).toBeInTheDocument();
    expect(screen.getByRole('main')).toContainElement(screen.getByTestId('dashboard-sdr'));
    expect(tiles).toEqual([]);
  });

  it('leaves an SDR sheet\'s hash alone on a phone (#bookmarks, #tune, #settings)', () => {
    setMedia({ [MOBILE]: true });
    for (const hash of ['#bookmarks', '#tune', '#settings']) {
      window.history.replaceState(null, '', `/en${hash}`);
      const { unmount } = renderWithDevice(<ControllerView />, sdr());
      act(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
      expect(window.location.hash).toBe(hash);
      unmount();
    }
  });

  it('publishes no ATS sheets and does not condense the chrome', () => {
    const published = vi.fn();
    eventBus.on('deviceIdentity', published);
    try {
      renderWithDevice(<ControllerView />, sdr());
      expect(published.mock.calls.some(([patch]) => 'sheets' in (patch ?? {}))).toBe(false);
      expect(document.documentElement.hasAttribute('data-condensed')).toBe(false);
    } finally {
      eventBus.off('deviceIdentity', published);
    }
  });

  it('still renders the persistent banners, inside its main landmark (the firmware-correction route)', () => {
    const shared = makeDeviceControl({ share: { pendingConfig: { f: 9580000 }, pendingSummary: '9580 kHz AM' } });
    renderWithDevice(<ControllerView />, { status: makeDeviceStatus({ deviceId: 'rtlsdr' }), control: shared });
    expect(screen.getByRole('main')).toContainElement(screen.getByRole('region', { name: 'Shared configuration' }));
  });

  it('switching the device back to the ATS Mini brings the ATS body and its hooks back', () => {
    let tiles = null;
    function Tiles() { tiles = useMorePanels(); return null; }
    const { rerender } = renderWithDevice(<><ControllerView /><Tiles /></>, sdr());
    expect(tiles).toEqual([]);
    rerender(<DeviceContexts status={makeDeviceStatus()} control={makeDeviceControl()}><ControllerView /><Tiles /></DeviceContexts>);
    expect(screen.queryByTestId('dashboard-sdr')).toBeNull();
    expect(screen.getByRole('region', { name: 'Connect your ATS Mini' })).toBeInTheDocument();
    expect(tiles.length).toBeGreaterThan(0);
  });
});
