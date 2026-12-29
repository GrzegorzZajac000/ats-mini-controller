import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeRadio, RADIO_SCENARIOS } from '../../e2e/support/fakeRadio.mjs';
import eventBus from '@/class/EventBus';
import { getDevice } from '@/devices/registry';
import { applyRadioParams } from '@/functions/applyRadioConfig';
import useVolumeLock from '@/hooks/controls/useVolumeLock';
import useKeyboardShortcuts from '@/hooks/useKeyboardShortcuts';
import useScreenshot from '@/hooks/useScreenshot';
import useWebMcp from '@/hooks/useWebMcp';
import connectionService from '@/services/ConnectionService';
import { VolumeLockedError } from '@/services/volumeLock';

// The remote bridge's volume lock, through every path that can change the
// radio volume, against the real ConnectionService, transports and decoder
// and the e2e fake radio (official 2.38 starts at volume 35).

const official = getDevice('official');
let radio;
let key;
const frames = [];
const onFrame = f => frames.push(f);
const until = (predicate, timeout = 2000) => vi.waitFor(() => { if (!predicate()) throw new Error('not yet'); }, { timeout, interval: 10 });
const volumeWrites = () => radio.written().replace(/[^Vv]/g, '');
const settle = () => new Promise(r => setTimeout(r, 120));

beforeEach(async () => {
  delete navigator.serial;
  delete navigator.bluetooth;
  frames.length = 0;
  radio = installFakeRadio(window, { ...RADIO_SCENARIOS.official238, frameMs: 20 });
  eventBus.on('serialLog', onFrame);
  expect(await connectionService.connect('usb')).toBe(true);
  await until(() => frames.length > 0);
  key = connectionService.lockVolume(47);
});

afterEach(async () => {
  connectionService.unlockVolume(key);
  await connectionService.disconnect().catch(() => {});
  eventBus.off('serialLog', onFrame);
});

describe('volume gate', () => {
  it('refuses sendCommand volumeUp / volumeDown and says why', async () => {
    const refused = vi.fn();
    eventBus.on('volumeLocked', refused);
    expect(await connectionService.sendCommand('volumeUp')).toBe(false);
    expect(await connectionService.sendCommand('volumeDown')).toBe(false);
    await settle();
    expect(volumeWrites()).toBe('');
    expect(refused).toHaveBeenCalledWith({ name: 'volumeUp', level: 47 });
    eventBus.off('volumeLocked', refused);
  });

  it('refuses raw V and v, but not a multi-character payload that contains them', async () => {
    await expect(connectionService.writeRaw('V')).rejects.toBeInstanceOf(VolumeLockedError);
    await expect(connectionService.writeRaw('v', { paced: false })).rejects.toBeInstanceOf(VolumeLockedError);
    await connectionService.writeRaw('B');
    await until(() => radio.written() === 'B');
  });

  it('lets the bridge’s own key through, then everything once unlocked', async () => {
    expect(await connectionService.sendCommand('volumeUp', { volumeKey: key })).toBe(true);
    await connectionService.writeRaw('V', { volumeKey: key });
    await until(() => frames.at(-1)?.volume === 37);
    await expect(connectionService.sendCommand('volumeUp', { volumeKey: {} })).resolves.toBe(false);
    expect(connectionService.unlockVolume({})).toBe(false);
    expect(connectionService.unlockVolume(key)).toBe(true);
    await connectionService.writeRaw('v');
    await until(() => frames.at(-1)?.volume === 36);
  });

  it('the ↑ / ↓ keys and every `command` event go through the same gate', async () => {
    const caps = official.resolveCapabilities(238);
    renderHook(() => { useKeyboardShortcuts(); useScreenshot(true, vi.fn(), caps); });
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowUp', key: 'ArrowUp' })); });
    act(() => { eventBus.emit('command', { command: 'volumeDown', screenshot: false }); });
    act(() => { eventBus.emit('command', { command: 'nextBand', screenshot: false }); });
    await until(() => radio.written() === 'B');
    await settle();
    expect(radio.written()).toBe('B');
  });

  it('WebMCP radio_command reports the lock instead of a send', async () => {
    const tools = new Map();
    document.modelContext = { registerTool: async tool => { tools.set(tool.name, tool); } };
    renderHook(() => useWebMcp({ tuneToFreqHz: vi.fn(), eibiStations: [], memorySlots: [], profile: official, capabilities: official.resolveCapabilities(238) }));
    await waitFor(() => expect(tools.has('radio_command')).toBe(true));
    const result = await tools.get('radio_command').execute({ command: 'volumeUp' });
    expect(result.content[0].text).toMatch(/locked at 47/);
    await settle();
    expect(volumeWrites()).toBe('');
    delete document.modelContext;
  });

  it('applying a shared config leaves the volume alone', async () => {
    await applyRadioParams({ vol: 10 }, () => frames.at(-1), { current: false }, undefined, official);
    await settle();
    expect(volumeWrites()).toBe('');
  });

  it('publishes the lock to the UI', () => {
    const { result } = renderHook(() => useVolumeLock());
    expect(result.current).toEqual({ locked: true, level: 47 });
    act(() => { connectionService.unlockVolume(key); });
    expect(result.current).toEqual({ locked: false, level: null });
  });
});
