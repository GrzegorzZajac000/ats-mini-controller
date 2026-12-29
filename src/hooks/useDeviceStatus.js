'use client';
import { useState, useEffect } from 'react';
import eventBus from '@/class/EventBus';

export default function useDeviceStatus() {
  const [deviceStatus, setDeviceStatus] = useState(null);

  useEffect(() => {
    const handleSerialLog = data => setDeviceStatus(data);
    eventBus.on('serialLog', handleSerialLog);
    return () => eventBus.off('serialLog', handleSerialLog);
  }, []);

  // Disconnect cleanup: react directly to the same connection-lifecycle
  // events useSerial() itself listens for, rather than requiring an
  // external effect to watch a `connected` boolean and call
  // `clearStatus()` — this hook has no such argument today, and adding one
  // just to plumb it through here would only recreate the dependency this
  // avoids.
  useEffect(() => {
    const handleConnectionChange = isConnected => {
      if (!isConnected) setDeviceStatus(null);
    };
    const handleDeviceLost = () => setDeviceStatus(null);
    eventBus.on('connectionChange', handleConnectionChange);
    eventBus.on('deviceLost', handleDeviceLost);
    return () => {
      eventBus.off('connectionChange', handleConnectionChange);
      eventBus.off('deviceLost', handleDeviceLost);
    };
  }, []);

  return { deviceStatus };
}
