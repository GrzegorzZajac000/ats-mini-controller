import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { usePathname } from '@/i18n/navigation';
import AppHeader from '@/shell/AppHeader/AppHeader';
import {
  RADIO_DOCK_KEY, readRadioDockCollapsed, resetRadioDockStore, setRadioDockCollapsed,
} from '@/shell/radioDockStore';
import { setMedia } from '../../../tests/setup/browserStubs';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import RadioDock from './RadioDock/RadioDock';

const DESKTOP = '(min-width: 1280px)';
const FRAME = {
  version: 238, frequencyHz: 9580000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k',
  agcIdx: 0, volume: 35, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02', tuningCapacitor: 0,
};
const SLOTS = [
  { slotNumber: 2, band: '49M', frequency: 6195000, mode: 'AM' },
  { slotNumber: 1, band: '31M', frequency: 9580000, mode: 'AM' },
  { slotNumber: 3, band: '', frequency: 0, mode: '' },
];
const status = () => makeDeviceStatus({ version: 238, deviceStatus: FRAME });
const connected = (extra = {}) => makeDeviceControl({
  serial: { connected: true, transport: 'usb', baudRate: 115200 },
  memory: { memorySlots: SLOTS, recallSlot: vi.fn(async () => false) },
  ...extra,
});
const dock = () => screen.findByRole('complementary', { name: 'Radio' });

// Load the dock's code before the first assertion: its first lookup would
// otherwise include the module load (300-420 ms under load) against findBy's 1 s.
beforeAll(() => vi.importActual('./RadioDock/ActiveDock'));

beforeEach(() => {
  vi.mocked(usePathname).mockReturnValue('/guides');
});
afterEach(() => {
  resetRadioDockStore();
  document.documentElement.removeAttribute('data-radio-dock');
});

describe('radioDockStore', () => {
  it('is open by default and remembers only a collapsed dock', () => {
    expect(readRadioDockCollapsed()).toBe(false);
    act(() => setRadioDockCollapsed(true));
    expect(localStorage.getItem(RADIO_DOCK_KEY)).toBe('collapsed');
    act(() => setRadioDockCollapsed(false));
    expect(localStorage.getItem(RADIO_DOCK_KEY)).toBeNull();
    expect(readRadioDockCollapsed()).toBe(false);
  });
});

describe('RadioDock: where it appears', () => {
  it('nothing without a radio', () => {
    const { container } = renderWithDevice(<RadioDock />, { status: status() });
    expect(container).toBeEmptyDOMElement();
  });

  for (const path of ['/', '/firmware']) {
    it(`nothing on ${path}, radio or not`, () => {
      vi.mocked(usePathname).mockReturnValue(path);
      const { container } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
      expect(container).toBeEmptyDOMElement();
    });
  }
});

describe('RadioDock: desktop', () => {
  beforeEach(() => setMedia({ [DESKTOP]: true }));

  it('docked and open by default: what is on, tune, controls, the first slots', async () => {
    const { control } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    const aside = await dock();
    expect(document.documentElement).toHaveAttribute('data-radio-dock', 'docked');
    expect(within(aside).getByRole('heading', { level: 2, name: 'Radio' })).toBeInTheDocument();
    expect(within(aside).getByText('USB · 115200 Bd')).toBeInTheDocument();
    const now = within(aside).getByRole('region', { name: 'Now playing' });
    expect(now).toHaveTextContent(/9\s580\.000\s*kHz/);
    expect(now).toHaveTextContent('RSSI42 dBµV');
    expect(within(aside).getByRole('textbox', { name: 'Frequency' })).toBeInTheDocument();
    expect(within(aside).getByRole('group', { name: 'Band' })).toHaveTextContent('31M');
    expect(within(aside).getByRole('slider', { name: 'Volume' })).toHaveValue('35');
    // Filled slots only, by slot number; a row tunes and never edits here.
    const slots = within(aside).getByRole('list', { name: 'Memory' });
    const rows = within(slots).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent('01');
    expect(rows[1]).toHaveTextContent('02');
    expect(within(slots).queryByRole('button', { name: /Edit slot/ })).toBeNull();
    await act(async () => within(slots).getAllByRole('button', { name: /Tune to slot/ })[0].click());
    expect(control.memory.recallSlot).toHaveBeenCalledWith(expect.objectContaining({ slotNumber: 1 }));
    expect(within(aside).getByRole('link', { name: 'Open controller' })).toHaveAttribute('href', '/en');
  });

  it('collapses to the rail and back; the choice is kept; focus follows the toggle', async () => {
    const { user } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    const aside = await dock();
    await user.click(within(aside).getByRole('button', { name: 'Radio panel', expanded: true }));
    const expand = within(aside).getByRole('button', { name: 'Radio panel', expanded: false });
    expect(expand).toHaveFocus();
    expect(localStorage.getItem(RADIO_DOCK_KEY)).toBe('collapsed');
    expect(document.documentElement).toHaveAttribute('data-radio-dock', 'rail');
    expect(within(aside).queryByRole('heading', { name: 'Radio' })).toBeNull();
    expect(aside).toHaveTextContent('9580');
    await user.click(expand);
    expect(within(aside).getByRole('button', { name: 'Radio panel', expanded: true })).toHaveFocus();
    expect(localStorage.getItem(RADIO_DOCK_KEY)).toBeNull();
  });
});

describe('RadioDock: tablet', () => {
  it('rests as a rail; the panel opens over the page and Escape closes it', async () => {
    const { user } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    const aside = await dock();
    expect(document.documentElement).toHaveAttribute('data-radio-dock', 'rail');
    const expand = within(aside).getByRole('button', { name: 'Radio panel', expanded: false });
    await user.click(expand);
    expect(within(aside).getByRole('heading', { level: 2, name: 'Radio' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(within(aside).queryByRole('heading', { name: 'Radio' })).toBeNull();
    expect(expand).toHaveFocus();
  });
});

describe('RadioDock: phone', () => {
  beforeEach(() => setMedia({ [MOBILE_QUERY]: true }));

  it('a mini bar with the frequency and volume; the sheet holds the panel', async () => {
    const { user } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    const bar = await screen.findByRole('region', { name: 'Radio' });
    expect(document.documentElement).toHaveAttribute('data-radio-dock', 'bar');
    expect(within(bar).getByRole('button', { name: 'Volume up' })).toBeEnabled();
    const open = within(bar).getByRole('button', { name: /Open the radio panel/ });
    expect(open).toHaveTextContent('AM · 31M');
    await user.click(open);
    const sheet = screen.getByRole('dialog', { name: 'Radio' });
    expect(within(sheet).getByRole('textbox', { name: 'Frequency' })).toBeInTheDocument();
    expect(open).toHaveAttribute('aria-expanded', 'true');
  });

  it('a tune starting closes the sheet', async () => {
    const { user } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    const open = within(await screen.findByRole('region', { name: 'Radio' })).getByRole('button', { name: /Open the radio panel/ });
    await user.click(open);
    expect(screen.getByRole('dialog', { name: 'Radio' })).toBeInTheDocument();
    act(() => eventBus.emit('radio:tuneStarted', { freqHz: 9580000 }));
    expect(open).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('RadioDock: the radio goes away', () => {
  beforeEach(() => setMedia({ [DESKTOP]: true }));

  it('says so, keeps the last reading, points to the controller; Close panel removes it', async () => {
    const { user } = renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    const aside = await dock();
    act(() => {
      eventBus.emit('serialLog', FRAME);
      eventBus.emit('deviceLost');
    });
    const alert = within(aside).getByRole('alert');
    expect(alert).toHaveTextContent('Radio disconnected');
    expect(within(alert).getByRole('link', { name: 'Reconnect on the controller' })).toHaveAttribute('href', '/en');
    expect(within(aside).getByText('Disconnected')).toBeInTheDocument();
    expect(within(aside).getByRole('region', { name: 'Now playing' })).toHaveTextContent('Last known');
    expect(within(aside).queryByRole('textbox', { name: 'Frequency' })).toBeNull();
    await user.click(within(alert).getByRole('button', { name: 'Close panel' }));
    // Still "connected" in this double, so the dock is back to normal.
    expect(within(aside).queryByRole('alert')).toBeNull();
  });
});

describe('AppHeader with a dock', () => {
  it('adds "Skip to radio controls" while a dock is on the page', async () => {
    const { rerender } = renderWithIntl(<AppHeader />);
    expect(screen.queryByRole('link', { name: 'Skip to radio controls' })).toBeNull();
    renderWithDevice(<RadioDock />, { status: status(), control: connected() });
    await dock();
    rerender(<AppHeader />);
    expect(screen.getByRole('link', { name: 'Skip to radio controls' })).toHaveAttribute('href', '#radio-dock');
  });
});
