import { StrictMode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getDevice, DEVICE_IDS } from '@/devices/registry';
import eventBus from '@/class/EventBus';
import useScreenshot from '@/hooks/useScreenshot';

// Auto-capture's per-connection default: on for official 2.41+ over USB,
// untouched for Bluetooth and older firmware, never overriding the user. And
// the connection's first capture on official 2.41+, taken on the first
// status frame instead of waiting for a first action.
const serial = vi.hoisted(() => ({
  transportType: null,
  connected: false,
  screenshotMode: false,
  asleep: false,
  sendCommand: null,
  cancelScreenshot() { this.screenshotMode = false; },
}));
vi.mock('@/services/SerialService', () => ({ default: serial }));

const official = getDevice(DEVICE_IDS.ATS_MINI_OFFICIAL);
const UNKNOWN = official.resolveCapabilities(null);
const V240 = official.resolveCapabilities(240);
const V241 = official.resolveCapabilities(241);

function mount() {
  const logs = [];
  const onLog = payload => logs.push(payload.message);
  eventBus.on('addLog', onLog);
  const hook = renderHook(({ connected, capabilities }) => useScreenshot(connected, undefined, capabilities), {
    initialProps: { connected: false, capabilities: UNKNOWN },
    wrapper: StrictMode,
  });
  return { ...hook, logs, stop: () => eventBus.off('addLog', onLog) };
}

// The radio connects over `transportType`, then its first status frame
// resolves `capabilities`.
function connect(hook, transportType, capabilities) {
  serial.transportType = transportType;
  hook.rerender({ connected: true, capabilities: UNKNOWN });
  hook.rerender({ connected: true, capabilities });
}

function disconnect(hook) {
  serial.transportType = null;
  hook.rerender({ connected: false, capabilities: UNKNOWN });
}

// What the radio was asked to capture with, in order.
const captures = () => serial.sendCommand.mock.calls.map(([name]) => name).filter(name => /^screenshot/.test(name));

// The image arriving: what WireDecoder emits at the end of a transfer.
function imageArrives() {
  const bmp = new Uint8Array(66);
  bmp[0] = 0x42; bmp[1] = 0x4d;
  act(() => { eventBus.emit('screenshotEnd', bmp); });
}

beforeEach(() => {
  serial.screenshotMode = false;
  serial.sendCommand = vi.fn(async () => true);
});

let hook;
afterEach(() => {
  hook?.stop();
  hook?.unmount();
  hook = null;
});

describe('auto-capture default', () => {
  it('turns on for 2.41 over USB once the version is known, and says so once', () => {
    hook = mount();
    serial.transportType = 'usb';
    hook.rerender({ connected: true, capabilities: UNKNOWN });
    expect(hook.result.current.autoScreenshot).toBe(false);
    hook.rerender({ connected: true, capabilities: V241 });
    expect(hook.result.current.autoScreenshot).toBe(true);
    expect(hook.logs.filter(m => /Auto-capture turned on/.test(m))).toHaveLength(1);
  });

  it('stays off over Bluetooth, and on older firmware over USB', () => {
    hook = mount();
    connect(hook, 'ble', V241);
    expect(hook.result.current.autoScreenshot).toBe(false);
    disconnect(hook);
    connect(hook, 'usb', V240);
    expect(hook.result.current.autoScreenshot).toBe(false);
  });

  it('keeps the user’s OFF for the rest of the connection', () => {
    hook = mount();
    connect(hook, 'usb', V241);
    act(() => hook.result.current.setAutoScreenshot(false));
    // A later capability object (a profile re-resolve) must not re-apply it.
    hook.rerender({ connected: true, capabilities: official.resolveCapabilities(241) });
    expect(hook.result.current.autoScreenshot).toBe(false);
  });

  it('undoes an untouched default on disconnect, so a Bluetooth radio does not inherit it', () => {
    hook = mount();
    connect(hook, 'usb', V241);
    disconnect(hook);
    expect(hook.result.current.autoScreenshot).toBe(false);
    connect(hook, 'ble', V241);
    expect(hook.result.current.autoScreenshot).toBe(false);
  });

  it('once the user has touched the switch, the ON is theirs and survives disconnect', () => {
    hook = mount();
    connect(hook, 'usb', V241);
    act(() => hook.result.current.setAutoScreenshot(false));
    act(() => hook.result.current.setAutoScreenshot(true));
    disconnect(hook);
    expect(hook.result.current.autoScreenshot).toBe(true);
  });

  it('applies again on the next USB 2.41 connection', () => {
    hook = mount();
    connect(hook, 'usb', V241);
    act(() => hook.result.current.setAutoScreenshot(false));
    disconnect(hook);
    connect(hook, 'usb', V241);
    expect(hook.result.current.autoScreenshot).toBe(true);
  });

  it('leaves an ON the user chose alone, also after disconnect', () => {
    hook = mount();
    act(() => hook.result.current.setAutoScreenshot(true));
    connect(hook, 'usb', V241);
    expect(hook.logs.filter(m => /Auto-capture turned on/.test(m))).toHaveLength(0);
    disconnect(hook);
    expect(hook.result.current.autoScreenshot).toBe(true);
  });
});

describe('first capture of a connection', () => {
  it('runs on the first 2.41 frame over USB, with `c`', () => {
    hook = mount();
    serial.transportType = 'usb';
    hook.rerender({ connected: true, capabilities: UNKNOWN });
    expect(captures()).toEqual([]);
    hook.rerender({ connected: true, capabilities: V241 });
    expect(captures()).toEqual(['screenshotBinary']);
    imageArrives();
    expect(hook.result.current.screenshot).toMatch(/^data:image\/bmp;base64,/);
  });

  it('is not taken over Bluetooth, where auto-capture stays off', () => {
    hook = mount();
    connect(hook, 'ble', V241);
    expect(captures()).toEqual([]);
  });

  it('is taken over Bluetooth too when the user already has auto-capture on', () => {
    hook = mount();
    act(() => hook.result.current.setAutoScreenshot(true));
    connect(hook, 'ble', V241);
    expect(captures()).toEqual(['screenshotBinary']);
  });

  it('is not taken on older firmware: the first frame is not a trigger there', () => {
    hook = mount();
    connect(hook, 'usb', V240);
    expect(captures()).toEqual([]);
  });

  it('makes the connection bootstrap’s own first request a no-op', () => {
    vi.useFakeTimers();
    try {
      hook = mount();
      connect(hook, 'usb', V241);
      imageArrives();
      act(() => { eventBus.emit('autoScreenshotRequest', { initial: true }); });
      act(() => { vi.runOnlyPendingTimers(); });
      expect(captures()).toEqual(['screenshotBinary']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still runs when the bootstrap asked before the first frame, while auto-capture was off', () => {
    vi.useFakeTimers();
    try {
      hook = mount();
      serial.transportType = 'usb';
      hook.rerender({ connected: true, capabilities: UNKNOWN });
      act(() => { eventBus.emit('autoScreenshotRequest', { initial: true }); });
      act(() => { vi.runOnlyPendingTimers(); });
      expect(captures()).toEqual([]);
      hook.rerender({ connected: true, capabilities: V241 });
      expect(captures()).toEqual(['screenshotBinary']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs again on the next connection', () => {
    hook = mount();
    connect(hook, 'usb', V241);
    imageArrives();
    disconnect(hook);
    connect(hook, 'usb', V241);
    expect(captures()).toEqual(['screenshotBinary', 'screenshotBinary']);
  });
});

describe('auto-capture after a command', () => {
  it('skips a press the radio never got (refused: the volume lock), and still captures after one it got', async () => {
    vi.useFakeTimers();
    try {
      hook = mount();
      act(() => hook.result.current.setAutoScreenshot(true));
      connect(hook, 'usb', V240);
      expect(captures()).toEqual([]);
      serial.sendCommand.mockImplementation(async name => name !== 'volumeUp');
      act(() => { eventBus.emit('command', { command: 'volumeUp' }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(serial.sendCommand).toHaveBeenCalledWith('volumeUp');
      expect(captures()).toEqual([]);
      act(() => { eventBus.emit('command', { command: 'nextBand' }); });
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      expect(captures()).toEqual(['screenshot']);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a capture requested while one is in flight', () => {
  it('waits for the image, then runs once, however many were asked for', () => {
    hook = mount();
    connect(hook, 'usb', V241);
    expect(captures()).toHaveLength(1);
    act(() => { hook.result.current.takeScreenshot(); });
    act(() => { hook.result.current.takeScreenshot(); });
    expect(captures()).toHaveLength(1);
    imageArrives();
    expect(captures()).toHaveLength(2);
    imageArrives();
    expect(captures()).toHaveLength(2);
  });

  it('is dropped when the capture in flight is cancelled', () => {
    hook = mount();
    connect(hook, 'usb', V241);
    act(() => { hook.result.current.takeScreenshot(); });
    act(() => { hook.result.current.cancelScreenshot(); });
    expect(serial.screenshotMode).toBe(false);
    expect(captures()).toHaveLength(1);
    // The next capture's image must not set off the one queued before the cancel.
    act(() => { hook.result.current.takeScreenshot(); });
    imageArrives();
    expect(captures()).toHaveLength(2);
  });
});
