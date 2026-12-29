import { act, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import Cockpit from '@/features/overlays/Cockpit/Cockpit';
import PipPanel from '@/features/overlays/PipPanel/PipPanel';
import { MOBILE_QUERY } from '@/hooks/useMediaQuery';
import { usePathname } from '@/i18n/navigation';
import connectionService from '@/services/ConnectionService';
import { resetBridgeStore } from '@/shell/bridgeStore';
import { resetRadioDockStore, setRadioDockCollapsed } from '@/shell/radioDockStore';
import RadioDock from '@/features/controller/RadioDock/RadioDock';
import { setMedia } from '../../../tests/setup/browserStubs';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';

const DESKTOP = '(min-width: 1280px)';
const FRAME = { version: 242, frequencyHz: 9_580_000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 47, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02' };
const status = () => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed' });
const control = () => makeDeviceControl({ serial: { connected: true, transport: 'usb', baudRate: 115200 } });
let key = null;
const commands = [];
const onCommand = c => commands.push(c.command);
const lock = () => act(() => { key = connectionService.lockVolume(47); });

beforeEach(() => {
  commands.length = 0;
  eventBus.on('command', onCommand);
  resetBridgeStore();
  vi.mocked(usePathname).mockReturnValue('/guides');
});
afterEach(() => {
  eventBus.off('command', onCommand);
  if (key) act(() => { connectionService.unlockVolume(key); });
  key = null;
  resetRadioDockStore();
  document.documentElement.removeAttribute('data-radio-dock');
});

const LOCK_SHORT = 'Locked at 75% while sharing';

describe('the dock while the radio is shared', () => {
  it('docked: the slider is unavailable and described', async () => {
    setMedia({ [DESKTOP]: true });
    renderWithDevice(<RadioDock />, { status: status(), control: control() });
    const aside = await screen.findByRole('complementary', { name: 'Radio' });
    lock();
    const slider = within(aside).getByRole('slider', { name: 'Volume' });
    expect(slider).toHaveAttribute('aria-disabled', 'true');
    expect(slider).toHaveAccessibleDescription(/Locked at 75% \(47 of 63\)/);
  });

  it('rail: the buttons are unavailable, described, and a press still goes to the gate (which says why)', async () => {
    setMedia({ [DESKTOP]: true });
    act(() => setRadioDockCollapsed(true));
    const { user } = renderWithDevice(<RadioDock />, { status: status(), control: control() });
    const aside = await screen.findByRole('complementary', { name: 'Radio' });
    lock();
    const up = within(aside).getByRole('button', { name: /volume up|increase volume/i });
    expect(up).toHaveAttribute('aria-disabled', 'true');
    expect(up).toHaveAccessibleDescription(LOCK_SHORT);
    await user.click(up);
    expect(commands).toEqual(['volumeUp']);
  });

  it('bar (phones): the same', async () => {
    setMedia({ [MOBILE_QUERY]: true });
    const { user } = renderWithDevice(<RadioDock />, { status: status(), control: control() });
    await screen.findByRole('region', { name: /Radio/ });
    lock();
    const down = screen.getByRole('button', { name: /volume down|decrease volume/i });
    expect(down).toHaveAttribute('aria-disabled', 'true');
    expect(down).toHaveAccessibleDescription(LOCK_SHORT);
    await user.click(down);
    expect(commands).toEqual(['volumeDown']);
  });
});

describe('the cockpit and the mini window while the radio is shared', () => {
  it('cockpit: step buttons and mute are unavailable and described', () => {
    renderWithDevice(<Cockpit open onClose={vi.fn()} />, { status: status(), control: control() });
    lock();
    const dialog = screen.getByRole('dialog', { name: 'Cockpit' });
    for (const name of [/volume down|decrease volume/i, /volume up|increase volume/i, /^(mute|unmute)/i]) {
      const el = within(dialog).getByRole('button', { name });
      expect(el, String(name)).toHaveAttribute('aria-disabled', 'true');
      expect(el, String(name)).toHaveAccessibleDescription(LOCK_SHORT);
    }
  });

  it('mini window: the mute button is unavailable and described', () => {
    renderWithDevice(<PipPanel connected />, { status: status(), control: control() });
    lock();
    const mute = screen.getByRole('button', { name: /^(mute|unmute)/i });
    expect(mute).toHaveAttribute('aria-disabled', 'true');
    expect(mute).toHaveAccessibleDescription(LOCK_SHORT);
  });
});
