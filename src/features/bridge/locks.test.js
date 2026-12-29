import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import eventBus from '@/class/EventBus';
import AudioPanel from '@/components/AudioPanel/AudioPanel';
import ControlsCard from '@/features/controller/ControlsCard/ControlsCard';
import PipPanel from '@/features/overlays/PipPanel/PipPanel';
import connectionService from '@/services/ConnectionService';
import { resetBridgeStore, setBridgeState } from '@/shell/bridgeStore';
import { makeDeviceControl, makeDeviceStatus, renderWithDevice } from '../../../tests/utils/contexts';

const FRAME = { version: 242, frequencyHz: 9_580_000, frequency: 9580, mode: 'AM', bandName: '31M', stepIdx: '5k', bandwidthIdx: '4.0k', agcIdx: 0, volume: 47, rssi: 42, snr: 18, bandCal: 0, voltage: '4.02' };
const status = () => makeDeviceStatus({ version: 242, deviceStatus: FRAME, detectorStatus: 'confirmed' });
const control = (extra = {}) => makeDeviceControl({ serial: { connected: true, transport: 'usb' }, ...extra });
let key = null;
const commands = [];
const onCommand = c => commands.push(c.command);

beforeEach(() => {
  commands.length = 0;
  eventBus.on('command', onCommand);
  resetBridgeStore();
});
afterEach(() => {
  eventBus.off('command', onCommand);
  if (key) act(() => { connectionService.unlockVolume(key); });
  key = null;
});
const lock = () => act(() => { key = connectionService.lockVolume(47); });

describe('volume controls while the radio is shared', () => {
  it('ControlsCard: the slider and mute stay focusable, unavailable, and say why', async () => {
    const { user } = renderWithDevice(<ControlsCard />, { status: status(), control: control() });
    lock();
    expect(screen.getByRole('heading', { name: 'Volume · locked while sharing' })).toBeInTheDocument();
    const up = screen.getByRole('button', { name: 'Increase Volume' });
    expect(up).toHaveAttribute('aria-disabled', 'true');
    expect(up).toHaveAccessibleDescription('Locked at 75% (47 of 63) so guests hear a steady level.');
    await user.click(up);
    const mute = screen.getByRole('button', { name: 'Mute' });
    expect(mute).toHaveAttribute('aria-disabled', 'true');
    await user.click(mute);
    fireEvent.change(screen.getByRole('slider', { name: 'Volume' }), { target: { value: '10' } });
    expect(commands).toEqual([]);
    expect(screen.getByRole('slider', { name: 'Volume' })).toHaveValue('47');
  });

  it('the mini window: volume buttons point at the lock and send nothing', async () => {
    const { user } = renderWithDevice(<PipPanel connected />, { status: status(), control: control() });
    lock();
    const down = screen.getByRole('button', { name: 'Volume down' });
    expect(down).toHaveAttribute('aria-disabled', 'true');
    expect(down).toHaveAccessibleDescription('Locked at 75% while sharing');
    await user.click(down);
    expect(commands).toEqual([]);
  });

  it('back to normal once unlocked', () => {
    renderWithDevice(<ControlsCard />, { status: status(), control: control() });
    lock();
    act(() => { connectionService.unlockVolume(key); });
    key = null;
    expect(screen.getByRole('button', { name: 'Increase Volume' })).not.toHaveAttribute('aria-disabled');
  });
});

describe('the audio input while sharing', () => {
  it('cannot be changed in the Audio panel, and says why', () => {
    const c = control({ audio: { audioActive: true, inputDevices: [{ kind: 'audioinput', deviceId: 'usb', label: 'USB Audio CODEC' }], inputId: 'usb' } });
    renderWithDevice(<AudioPanel host={{ label: 'Audio', active: true, registerOnOpen: () => () => {} }} />, { status: status(), control: c });
    act(() => setBridgeState({ active: true }));
    const select = screen.getAllByRole('combobox')[0];
    expect(select).toHaveAttribute('aria-disabled', 'true');
    expect(select).not.toBeDisabled();
    expect(select).toHaveAccessibleDescription(/In use for sharing/);
    expect(select).toHaveAccessibleName('Input (from radio)');
    fireEvent.change(select, { target: { value: 'other' } });
    expect(c.audio.selectInput).not.toHaveBeenCalled();
  });

  it('unlocks once the sound card is lost, so the host can pick an input again', () => {
    const c = control({ audio: { audioActive: true, inputDevices: [{ kind: 'audioinput', deviceId: 'usb', label: 'USB Audio CODEC' }, { kind: 'audioinput', deviceId: 'other', label: 'Other' }], inputId: 'usb' } });
    renderWithDevice(<AudioPanel host={{ label: 'Audio', active: true, registerOnOpen: () => () => {} }} />, { status: status(), control: c });
    act(() => setBridgeState({ active: true, audioLost: true }));
    const select = screen.getAllByRole('combobox')[0];
    expect(select).not.toHaveAttribute('aria-disabled');
    expect(select).not.toHaveAccessibleDescription(/In use for sharing/);
    fireEvent.change(select, { target: { value: 'other' } });
    expect(c.audio.selectInput).toHaveBeenCalledWith('other');
  });
});

describe('Mute this tab in the Audio panel', () => {
  const panel = () => <AudioPanel host={{ label: 'Audio', active: true, registerOnOpen: () => () => {} }} />;
  const c = () => control({ audio: { audioActive: true, inputDevices: [], inputId: 'usb' } });

  it('sets the element\'s muted property from the bridge store and clears it again', () => {
    const { container } = renderWithDevice(panel(), { status: status(), control: c() });
    const el = container.querySelector('audio');
    expect(el.muted).toBe(false);
    act(() => setBridgeState({ active: true, tabMuted: true }));
    expect(el.muted).toBe(true);
    act(() => setBridgeState({ active: false, tabMuted: false }));
    expect(el.muted).toBe(false);
  });

  it('a remounted panel picks the flag up without any observer', () => {
    act(() => setBridgeState({ active: true, tabMuted: true }));
    const first = renderWithDevice(panel(), { status: status(), control: c() });
    expect(first.container.querySelector('audio').muted).toBe(true);
    first.unmount();
    const second = renderWithDevice(panel(), { status: status(), control: c() });
    expect(second.container.querySelector('audio').muted).toBe(true);
  });
});
