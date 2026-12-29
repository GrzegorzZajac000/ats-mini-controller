import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import ToastStack from '@/features/overlays/ToastStack/ToastStack';
import useToast from '@/hooks/useToast';
import { getBridgeState, resetBridgeStore, setBridgeState } from '@/shell/bridgeStore';
import MenuButton from '@/ui/MenuButton/MenuButton';
import { DeviceContexts, makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';
import { renderWithIntl } from '../../../tests/utils/render';
import SharingChip from './SharingChip/SharingChip';
import { shareAvailability } from './shareAvailability';
import useShareEntry from './useShareEntry';

const FRAME = { version: 242, frequencyHz: 9_580_000, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 35, rssi: 42, snr: 18 };
const confirmed = (extra = {}) => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed', ...extra });
const connected = () => makeDeviceControl({ serial: { connected: true, transport: 'ble' } });

beforeEach(() => {
  resetBridgeStore();
  Object.defineProperty(navigator, 'userAgentData', { value: { mobile: false }, configurable: true });
});
afterEach(() => {
  delete navigator.userAgentData;
});

describe('Share radio entry', () => {
  it('is for desktops only, and says why it cannot start', () => {
    expect(shareAvailability({ mobile: undefined, connected: true })).toEqual({ visible: false, reason: null });
    expect(shareAvailability({ mobile: true, connected: true })).toEqual({ visible: false, reason: null });
    const base = { mobile: false, connected: true, identityConfirmed: true, deviceId: 'official', statusStream: 'csv15', hasStatus: true, volume: 35 };
    expect(shareAvailability(base)).toEqual({ visible: true, reason: null });
    expect(shareAvailability({ ...base, connected: false }).reason).toBe('noRadio');
    expect(shareAvailability({ ...base, identityConfirmed: false }).reason).toBe('identity');
    expect(shareAvailability({ ...base, deviceId: 'berndt' }).reason).toBe('firmware');
    expect(shareAvailability({ ...base, hasStatus: false, volume: undefined }).reason).toBe('noStatus');
    expect(shareAvailability({ ...base, volume: undefined }).reason).toBe('noVolume');
  });

  it('builds the menu item from the device contexts and opens the dialog', () => {
    const entry = probeEntry(confirmed(), connected());
    expect(entry).toMatchObject({ id: 'share', label: 'Share radio', disabledReason: undefined });
    const opened = vi.fn();
    eventBus.on('bridge:open', opened);
    entry.onSelect();
    expect(opened).toHaveBeenCalled();
  });

  it('is unavailable with Berndt, and hidden without UA-CH', () => {
    expect(probeEntry(confirmed({ deviceId: 'berndt' }), connected()).disabledReason).toBe('Not available for this firmware');
    expect(probeEntry(confirmed(), makeDeviceControl()).disabledReason).toBe('Connect a radio first');
    expect(probeEntry(confirmed({ deviceStatus: null }), connected()).disabledReason).toBe("Waiting for the radio's status");
    delete navigator.userAgentData;
    expect(probeEntry(confirmed(), connected())).toBe(null);
  });

  it('while sharing it opens the panel instead', () => {
    act(() => setBridgeState({ active: true }));
    const entry = probeEntry(confirmed(), connected());
    expect(entry.label).toBe('Sharing');
    const toggled = vi.fn();
    eventBus.on('bridge:togglePanel', toggled);
    entry.onSelect();
    expect(toggled).toHaveBeenCalledWith(true);
  });

  it('a menu item with a reason stays focusable, says why, and does nothing', async () => {
    const onSelect = vi.fn();
    const { user } = renderWithIntl(<MenuButton label="Radio tools" items={[{ id: 'share', label: 'Share radio', disabledReason: 'Connect a radio first', onSelect }]} />);
    await user.click(screen.getByRole('button', { name: 'Radio tools' }));
    const item = screen.getByRole('button', { name: 'Share radio' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    expect(item).toHaveAccessibleDescription('Connect a radio first');
    expect(item).not.toBeDisabled();
    await user.click(item);
    expect(onSelect).not.toHaveBeenCalled();
  });
});

function probeEntry(status, control) {
  let entry;
  function Probe() {
    entry = useShareEntry();
    return null;
  }
  const { unmount } = renderWithDevice(<Probe />, { status, control });
  unmount();
  return entry;
}

describe('bridge store', () => {
  it('publishes active, guests, panelOpen and busy', () => {
    expect(getBridgeState()).toEqual({ active: false, guests: 0, panelOpen: false, busy: false, audioLost: false, signalingLost: false, tabMuted: false });
    setBridgeState({ busy: true });
    expect(getBridgeState().busy).toBe(true);
    setBridgeState({ busy: false, active: true });
    expect(getBridgeState()).toEqual({ active: true, guests: 0, panelOpen: false, busy: false, audioLost: false, signalingLost: false, tabMuted: false });
  });
});

describe('Sharing chip', () => {
  it('appears only while sharing, names the guest count and controls the panel', async () => {
    const { user, container } = renderWithIntl(<SharingChip />);
    expect(container).toBeEmptyDOMElement();
    act(() => setBridgeState({ active: true, guests: 2, panelOpen: false }));
    const chip = screen.getByRole('button', { name: 'Sharing · 2 guests' });
    expect(chip).toHaveAttribute('aria-expanded', 'false');
    expect(chip).toHaveAttribute('aria-controls', 'bridge-sharing-panel');
    const toggled = vi.fn();
    eventBus.on('bridge:togglePanel', toggled);
    await user.click(chip);
    expect(toggled).toHaveBeenCalled();
  });
});

describe('polite warnings', () => {
  it('a warning raised with live: polite lands in the status region', () => {
    function Stack() {
      const toast = useToast();
      return <DeviceContexts control={makeDeviceControl({ toast })}><button type="button" onClick={() => toast.showToast('Server unreachable', 'warning', 6000, null, { live: 'polite' })}>raise</button><ToastStack /></DeviceContexts>;
    }
    renderWithIntl(<Stack />);
    fireEvent.click(screen.getByRole('button', { name: 'raise' }));
    expect(within(screen.getByRole('status')).getByText('Server unreachable')).toBeInTheDocument();
    expect(within(screen.getByRole('alert')).queryByText('Server unreachable')).toBeNull();
  });
});
