'use client';
import { useState, useEffect, useCallback, useSyncExternalStore } from 'react';
import connectionService from '@/services/ConnectionService';
import eventBus from '@/class/EventBus';
import useDemo from '@/demo/useDemo';
import config from '@/const/config';

// `useSyncExternalStore` bridges values that live outside React (here:
// `navigator` capabilities and localStorage). It returns the
// `getServerSnapshot()` value on the server and falls forward to
// `getSnapshot()` on the client, which lets us avoid hydration mismatches
// without setState-in-effect (which the new lint rule flags).

const noopSubscribe = () => () => {};
const getFalseServerSnapshot = () => false;

const getBleSnapshot = () =>
  typeof navigator !== 'undefined' && typeof navigator.bluetooth !== 'undefined';
const getUsbSnapshot = () =>
  typeof navigator !== 'undefined' && typeof navigator.serial !== 'undefined';

// Custom event so writes from setTransport notify subscribers in the
// same tab; cross-tab updates come for free via the native `storage`
// event.
const TRANSPORT_EVENT = 'ats-mini:transport-changed';

const getTransportSnapshot = () => {
  if (typeof window === 'undefined') return config.transport.default;
  try {
    const stored = window.localStorage.getItem(config.transport.storageKey);
    if (stored === 'usb' || stored === 'ble') {
      if (stored === 'ble' && !getBleSnapshot()) return 'usb';
      if (stored === 'usb' && !getUsbSnapshot() && getBleSnapshot()) return 'ble';
      return stored;
    }
  } catch {}
  // A browser with Web Bluetooth but no Web Serial (Android Chrome): the only
  // transport it can use, not a USB choice whose Connect does nothing.
  if (config.transport.default === 'usb' && !getUsbSnapshot() && getBleSnapshot()) return 'ble';
  return config.transport.default;
};
const getTransportServerSnapshot = () => config.transport.default;
const subscribeToTransport = cb => {
  window.addEventListener(TRANSPORT_EVENT, cb);
  window.addEventListener('storage', cb);
  return () => {
    window.removeEventListener(TRANSPORT_EVENT, cb);
    window.removeEventListener('storage', cb);
  };
};

export default function useSerial() {
  // From the service, not `false`: the port is a module singleton and can be
  // open when this hook mounts again (a remount after a client-side trip
  // away, a locale switch). Starting from `false` over an open port left the
  // UI offering a Connect that did nothing and no Disconnect. On the server
  // and on a fresh page load the service is idle, so this is still `false`.
  const [connected, setConnected] = useState(() => connectionService.connected);
  // The rate the UI shows and asks for. A transport may open at a different
  // one (a confirmed profile declares its own), and says so via
  // 'baudRateChange' — see the effect below.
  const [baudRate, setBaudRate] = useState(() => (connectionService.connected && connectionService.baudRate) || config.serial.defaultBaudRate);

  const bleAvailable = useSyncExternalStore(
    noopSubscribe, getBleSnapshot, getFalseServerSnapshot,
  );
  const usbAvailable = useSyncExternalStore(
    noopSubscribe, getUsbSnapshot, getFalseServerSnapshot,
  );
  const transport = useSyncExternalStore(
    subscribeToTransport, getTransportSnapshot, getTransportServerSnapshot,
  );

  const demo = useDemo();

  useEffect(() => {
    const handleConnectionChange = isConnected => setConnected(isConnected);
    // Emitted on open and on reopen with the rate the port is ACTUALLY at,
    // so the selector stops claiming a rate nobody is using.
    const handleBaudRateChange = rate => {
      if (typeof rate === 'number' && rate > 0) setBaudRate(rate);
    };
    const handleDeviceLost = async () => {
      try { await connectionService.disconnect(); } catch {}
      setConnected(false);
    };

    eventBus.on('connectionChange', handleConnectionChange);
    eventBus.on('deviceLost', handleDeviceLost);
    eventBus.on('baudRateChange', handleBaudRateChange);
    return () => {
      eventBus.off('connectionChange', handleConnectionChange);
      eventBus.off('deviceLost', handleDeviceLost);
      eventBus.off('baudRateChange', handleBaudRateChange);
    };
  }, []);

  const setTransport = useCallback(t => {
    if (t !== 'usb' && t !== 'ble') return;
    if (t === 'ble' && !getBleSnapshot()) return;
    if (t === 'usb' && !getUsbSnapshot()) return;
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(config.transport.storageKey, t);
        window.dispatchEvent(new Event(TRANSPORT_EVENT));
      }
    } catch {}
  }, []);

  const connect = useCallback(async () => {
    const opts = transport === 'usb' ? { baudRate } : {};
    return await connectionService.connect(transport, opts);
  }, [transport, baudRate]);

  const disconnect = useCallback(async () => {
    try { await connectionService.disconnect(); } catch {}
    setConnected(false);
  }, []);

  return {
    connected,
    baudRate,
    setBaudRate,
    // What the live link is; the person's own choice stays stored behind it.
    transport: demo ? 'demo' : transport,
    setTransport,
    bleAvailable,
    usbAvailable,
    connect,
    disconnect,
  };
}
