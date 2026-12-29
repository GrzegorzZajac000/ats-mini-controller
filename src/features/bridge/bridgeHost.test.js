import { act, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import { resetBridgeStore, setBridgeState } from '@/shell/bridgeStore';
import SearchPalette from '@/shell/search/SearchPalette';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import BridgeHost from './BridgeHost';
import BridgeHostMount from './BridgeHostMount';
import useBridgeHost, { setHostControllerForTests } from './useBridgeHost';

const FRAME = { version: 242, frequencyHz: 9_580_000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 47, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02' };
const status = () => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed' });
const control = () => makeDeviceControl({ serial: { connected: true, transport: 'usb' } });

// A controller with a snapshot a test can move.
const ACTIVE = {
  link: 'https://atsminiradio.test/en/remote#Usxh8pRpCcE4iSik0cXOTw', password: 'k7m2q9xd4tpew8hn', control: false,
  steps: { volume: 'done', session: 'done', link: 'done' }, session: { phase: 'sharing', guests: [] },
};
function fakeController(over = {}) {
  let snapshot = { stage: 'setup', dialogOpen: false, panelOpen: false, confirm: null, session: null, steps: {}, ...(over.stage === 'active' ? ACTIVE : {}), ...over };
  const listeners = new Set();
  const c = {
    subscribe: l => { listeners.add(l); return () => listeners.delete(l); },
    getSnapshot: () => snapshot,
    move(patch) { snapshot = { ...snapshot, ...patch }; act(() => listeners.forEach(l => l())); },
    bind: vi.fn(), statusFrame: vi.fn(), connectionChanged: vi.fn(), volumeRefused: vi.fn(), audioChanged: vi.fn(), pageHide: vi.fn(),
    openDialog: vi.fn(() => { snapshot = { ...snapshot, dialogOpen: true }; }),
    togglePanel: vi.fn(), askFirmware: vi.fn(), closeDialog: vi.fn(), closePanel: vi.fn(), askStop: vi.fn(), dismissConfirm: vi.fn(),
    stop: vi.fn(async () => {}), start: vi.fn(), cancel: vi.fn(), setControl: vi.fn(), takeControlBack: vi.fn(), kick: vi.fn(),
  };
  return c;
}

beforeEach(() => {
  resetBridgeStore();
  usePathname.mockReturnValue('/guides');
  Element.prototype.checkVisibility = function checkVisibility() { return !this.closest('[data-test-hidden]'); };
});
afterEach(() => {
  setHostControllerForTests(null);
  delete Element.prototype.checkVisibility;
  usePathname.mockReturnValue('/');
  document.documentElement.removeAttribute('data-radio-dock');
});

describe('BridgeHost', () => {
  it('opens the Share dialog on mount, unless a share is running or starting', () => {
    const fresh = fakeController();
    setHostControllerForTests(fresh);
    const first = renderWithDevice(<BridgeHost />, { status: status(), control: control() });
    expect(fresh.openDialog).toHaveBeenCalledTimes(1);
    first.unmount();
    setHostControllerForTests(null);
    const running = fakeController({ stage: 'active' });
    setHostControllerForTests(running);
    act(() => setBridgeState({ active: true }));
    const second = renderWithDevice(<BridgeHost />, { status: status(), control: control() });
    expect(running.openDialog).not.toHaveBeenCalled();
    second.unmount();
    act(() => setBridgeState({ active: false, busy: true }));
    const starting = fakeController({ stage: 'starting', steps: { volume: 'busy', session: 'todo', link: 'todo' }, volume: 35 });
    setHostControllerForTests(starting);
    renderWithDevice(<BridgeHost />, { status: status(), control: control() });
    expect(starting.openDialog).not.toHaveBeenCalled();
  });

  it('brings its own toast stack when neither the controller nor a radio dock has one', () => {
    setHostControllerForTests(fakeController());
    const { unmount } = renderWithDevice(<BridgeHost />, { status: status(), control: control() });
    expect(document.querySelectorAll('[data-inert-exempt]').length).toBeGreaterThan(0);
    unmount();
    // The controller page: NextOverlays has it.
    usePathname.mockReturnValue('/');
    renderWithDevice(<BridgeHost />, { status: status(), control: control() });
    expect(document.querySelectorAll('[data-inert-exempt]').length).toBe(0);
  });

  it('does not add a second one beside the radio dock’s', () => {
    document.documentElement.setAttribute('data-radio-dock', 'docked');
    setHostControllerForTests(fakeController());
    renderWithDevice(<BridgeHost />, { status: status(), control: control() });
    expect(document.querySelectorAll('[data-inert-exempt]').length).toBe(0);
  });

  it('after Stop, with the opener gone, focus goes to the Radio tools button, not <body>', async () => {
    const c = fakeController({ stage: 'active', dialogOpen: false });
    setHostControllerForTests(c);
    usePathname.mockReturnValue('/');
    renderWithDevice(
      <>
        <div data-bridge-return="menu"><button type="button">Radio tools</button></div>
        <BridgeHost />
      </>,
      { status: status(), control: control() },
    );
    const tools = screen.getByRole('button', { name: 'Radio tools' });
    expect(tools).not.toHaveFocus();
    c.move({ stage: 'setup', dialogOpen: false });
    await waitFor(() => expect(tools).toHaveFocus());
  });

  it('"Keep sharing" after Stop was asked from a toast (gone by then): focus goes to Radio tools, not <body>', async () => {
    const c = fakeController({ stage: 'active', dialogOpen: false, confirm: { kind: 'stop' } });
    setHostControllerForTests(c);
    act(() => setBridgeState({ active: true }));
    usePathname.mockReturnValue('/');
    renderWithDevice(
      <>
        <div data-bridge-return="menu"><button type="button">Radio tools</button></div>
        <BridgeHost />
      </>,
      { status: status(), control: control() },
    );
    const tools = screen.getByRole('button', { name: 'Radio tools' });
    act(() => document.activeElement?.blur());
    c.move({ confirm: null });
    await waitFor(() => expect(tools).toHaveFocus());
  });

  it('on a content page focus goes to the header’s brand link', async () => {
    const c = fakeController({ stage: 'setup', dialogOpen: true });
    setHostControllerForTests(c);
    renderWithDevice(
      <>
        <Link href="/" data-bridge-return="header">ATS Mini Controller</Link>
        <BridgeHost />
      </>,
      { status: status(), control: control() },
    );
    c.move({ dialogOpen: false });
    await waitFor(() => expect(document.querySelector('[data-bridge-return="header"]')).toHaveFocus());
  });

  it('while sharing, selecting the installer in the search palette brings up "Stop sharing first?"', async () => {
    const c = fakeController({ stage: 'active' });
    c.openDialog = vi.fn();
    c.askFirmware = vi.fn((href, returnTo) => c.move({ confirm: { kind: 'firmware', href, returnTo } }));
    setHostControllerForTests(c);
    const router = useRouter();
    router.push.mockClear();
    router.replace.mockClear();
    const Page = () => <><BridgeHost /><SearchPalette open onClose={vi.fn()} /></>;
    const { rerender, user } = renderWithDevice(<Page />, { status: status(), control: control() });
    const input = await screen.findByRole('combobox', { name: 'Search pages and stations' });
    await user.type(input, 'firmware installer');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(expect.stringContaining('/firmware')));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    usePathname.mockReturnValue('/firmware'); // the navigation landed
    rerender(<Page />);
    const dialog = await screen.findByRole('alertdialog', { name: 'Stop sharing first?' });
    await user.click(within(dialog).getByRole('button', { name: 'Keep sharing' }));
    // Lands on the page before the installer, however it was reached.
    expect(router.replace).toHaveBeenCalledWith('/guides');
  });

  it('focus after Stop on a content page: the visible search button, before the brand link', async () => {
    const c = fakeController({ stage: 'setup', dialogOpen: true });
    setHostControllerForTests(c);
    renderWithDevice(
      <>
        <Link href="/" data-bridge-return="header">ATS Mini Controller</Link>
        <span data-test-hidden=""><button type="button" data-bridge-return="search">Hidden search</button></span>
        <button type="button" data-bridge-return="search">Search</button>
        <span data-test-hidden=""><div data-bridge-return="menu"><button type="button">Radio tools</button></div></span>
        <BridgeHost />
      </>,
      { status: status(), control: control() },
    );
    c.move({ dialogOpen: false });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Search' })).toHaveFocus());
  });

  it('keeps the same Share dialog through setup, sharing, Stop and setup', () => {
    const c = fakeController({ stage: 'setup' });
    c.openDialog = vi.fn();
    setHostControllerForTests(c);
    renderWithDevice(<BridgeHost />, { status: status(), control: control() });
    const node = document.querySelector('dialog');
    c.move({ stage: 'active', ...ACTIVE });
    expect(document.querySelector('dialog')).toBe(node);
    c.move({ stage: 'setup', link: null, password: null, session: null });
    expect(document.querySelector('dialog')).toBe(node);
  });
});

describe('BridgeHostMount', () => {
  it('renders nothing until asked, then the host; it also stays while busy', async () => {
    const c = fakeController();
    setHostControllerForTests(c);
    const { container } = renderWithDevice(<BridgeHostMount />, { status: status(), control: control() });
    expect(container).toBeEmptyDOMElement();
    act(() => setBridgeState({ busy: true }));
    await waitFor(() => expect(c.bind).toHaveBeenCalled());
  });

  it('loads the host on bridge:open', async () => {
    const c = fakeController();
    setHostControllerForTests(c);
    renderWithDevice(<BridgeHostMount />, { status: status(), control: control() });
    act(() => { eventBus.emit('bridge:open'); });
    await waitFor(() => expect(c.openDialog).toHaveBeenCalledTimes(1));
  });
});
