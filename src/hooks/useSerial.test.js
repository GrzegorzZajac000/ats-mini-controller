import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import eventBus from '@/class/EventBus';
import connectionService from '@/services/ConnectionService';
import useSerial from './useSerial';

describe('useSerial', () => {
  afterEach(() => vi.restoreAllMocks());

  it('a fresh start is disconnected at the default rate', () => {
    const { result } = renderHook(() => useSerial());
    expect(result.current.connected).toBe(false);
    expect(result.current.baudRate).toBe(115200);
  });

  // The port is a module singleton: a remount (a locale switch, the current
  // UI's page after a client-side trip) can meet an open port. Starting from
  // `false` there left a Connect that did nothing and no Disconnect.
  it('mounting over an open port starts connected, at the port’s rate', () => {
    vi.spyOn(connectionService, 'connected', 'get').mockReturnValue(true);
    vi.spyOn(connectionService, 'baudRate', 'get').mockReturnValue(57600);
    const { result } = renderHook(() => useSerial());
    expect(result.current.connected).toBe(true);
    expect(result.current.baudRate).toBe(57600);
  });

  it('follows connectionChange', () => {
    const { result } = renderHook(() => useSerial());
    act(() => eventBus.emit('connectionChange', true));
    expect(result.current.connected).toBe(true);
    act(() => eventBus.emit('connectionChange', false));
    expect(result.current.connected).toBe(false);
  });

  // Android Chrome has Web Bluetooth and no Web Serial: a USB choice there
  // left a Connect that did nothing.
  describe('the transport a browser can actually use', () => {
    const setApis = ({ serial, bluetooth }) => {
      Object.defineProperty(navigator, 'serial', { value: serial ? {} : undefined, configurable: true });
      Object.defineProperty(navigator, 'bluetooth', { value: bluetooth ? {} : undefined, configurable: true });
    };
    afterEach(() => { delete navigator.serial; delete navigator.bluetooth; localStorage.clear(); });

    it('Bluetooth only: Bluetooth, whether or not USB was stored', () => {
      setApis({ serial: false, bluetooth: true });
      expect(renderHook(() => useSerial()).result.current.transport).toBe('ble');
      localStorage.setItem('ats-mini-transport', 'usb');
      expect(renderHook(() => useSerial()).result.current.transport).toBe('ble');
    });

    it('both available: the stored choice; Web Serial only: USB', () => {
      setApis({ serial: true, bluetooth: true });
      localStorage.setItem('ats-mini-transport', 'ble');
      expect(renderHook(() => useSerial()).result.current.transport).toBe('ble');
      setApis({ serial: true, bluetooth: false });
      expect(renderHook(() => useSerial()).result.current.transport).toBe('usb');
    });
  });
});
