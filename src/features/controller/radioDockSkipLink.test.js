import { act, screen } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import { usePathname } from '@/i18n/navigation';
import { subscribe } from '@/sdr/sdrStore';
import { resetDeviceFamilyStore, setDeviceFamily } from '@/shell/deviceFamilyStore';
import AppHeader from '@/shell/AppHeader/AppHeader';
import { resetRadioDockStore } from '@/shell/radioDockStore';
import { setMedia } from '../../../tests/setup/browserStubs';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import RadioDock from './RadioDock/RadioDock';

// The dock's code (ActiveDock) loads on demand, so on the first content page
// after connecting there is a moment when RadioDock has decided on a dock that
// is not rendered yet. "Skip to radio controls" must not exist in that moment:
// activating a link to a missing #radio-dock changes the URL and leaves focus
// where it was (seen in e2e under load). Its own file: the gate below holds
// the REAL module back, and next/dynamic caches a module once it has loaded,
// so no other test in a file could run before it and still see the gap.
const gate = vi.hoisted(() => {
  let open;
  const opened = new Promise(resolve => { open = resolve; });
  return { opened, open };
});
vi.mock('./RadioDock/ActiveDock', async importOriginal => {
  await gate.opened;
  return importOriginal();
});
// The SDR dock follows the same rule: its entry, mocked here,
// tells the header through host.setPresent in a layout effect of
// the mounted dock, and its chunk is held back the same way.
const sdrGate = vi.hoisted(() => {
  let open;
  const opened = new Promise(resolve => { open = resolve; });
  return { opened, open };
});
vi.mock('@/features/sdr/SdrDock/SdrDockEntry', async () => {
  await sdrGate.opened;
  return {
    default: function SdrDockEntry({ host }) {
      useLayoutEffect(() => {
        host.setPresent(true);
        return () => host.setPresent(false);
      }, [host]);
      return <aside id={host.id} tabIndex={-1} aria-label="Receiver" />;
    },
  };
});

const FRAME = {
  version: 238, frequencyHz: 9580000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k',
  agcIdx: 0, volume: 35, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02', tuningCapacitor: 0,
};

// Load the real module tree before the test, so only the gate decides when
// it arrives (a cold transform under load can outlast findBy's 1 s).
beforeAll(() => vi.importActual('./RadioDock/ActiveDock'));
beforeEach(() => {
  vi.mocked(usePathname).mockReturnValue('/guides');
  setMedia({ '(min-width: 1280px)': true });
});
afterEach(() => {
  resetRadioDockStore();
  resetDeviceFamilyStore();
  document.documentElement.removeAttribute('data-radio-dock');
});

it('offers "Skip to radio controls" only once the dock it leads to is rendered', async () => {
  renderWithIntl(<AppHeader />);
  renderWithDevice(<RadioDock />, {
    status: makeDeviceStatus({ version: 238, deviceStatus: FRAME }),
    control: makeDeviceControl({ serial: { connected: true, transport: 'usb', baudRate: 115200 } }),
  });
  // Let everything but the held-back chunk settle.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(document.getElementById('radio-dock')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Skip to radio controls' })).toBeNull();

  gate.open();
  expect(await screen.findByRole('complementary', { name: 'Radio' })).toHaveAttribute('id', 'radio-dock');
  expect(screen.getByRole('link', { name: 'Skip to radio controls' })).toHaveAttribute('href', '#radio-dock');
});

it('the SDR dock: "Skip to radio controls" only once the SDR dock is rendered', async () => {
  act(() => setDeviceFamily('rtlsdr'));
  const keep = subscribe(() => {});
  eventBus.emit('sdrStatus', { status: 'running', error: null, deviceInfo: null });
  renderWithIntl(<AppHeader />);
  renderWithDevice(<RadioDock />);
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
  expect(document.getElementById('radio-dock')).toBeNull();
  expect(screen.queryByRole('link', { name: 'Skip to radio controls' })).toBeNull();

  sdrGate.open();
  expect(await screen.findByRole('complementary', { name: 'Receiver' })).toHaveAttribute('id', 'radio-dock');
  expect(screen.getByRole('link', { name: 'Skip to radio controls' })).toHaveAttribute('href', '#radio-dock');
  act(() => eventBus.emit('sdrStatus', { status: 'idle', error: null, deviceInfo: null }));
  expect(screen.queryByRole('link', { name: 'Skip to radio controls' })).toBeNull();
  keep();
});
