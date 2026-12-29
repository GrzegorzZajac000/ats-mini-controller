'use client';

import { createContext, useContext } from 'react';
import useDeviceStatus from '@/hooks/useDeviceStatus';
import useFirmware from '@/hooks/useFirmware';
import useFirmwareDetection from '@/hooks/useFirmwareDetection';

/**
 * Fast-changing device state — a connected radio streams a status frame
 * roughly twice a second (see useDeviceStatus), and `deviceStatus` is what
 * carries that frame. This context's value is DELIBERATELY a fresh object
 * on every one of those ticks: `deviceStatus` itself is a new object per
 * frame (WireDecoder → EventBus 'serialLog' → useDeviceStatus's setState),
 * so there is nothing to gain by memoizing the wrapper around it — any
 * consumer of this context already re-renders at ~2 Hz by necessity, because
 * that is the whole point of subscribing to it.
 *
 * `device`/`capabilities`/`version`/`versionLabel`/`firmwareType`/`detection`
 * live here too, alongside `deviceStatus`, rather than in the control
 * context, because the components that need capabilities/device identity
 * (ControlButtons, ScannerModal, SeekPanel) already need `deviceStatus` in
 * the same breath — bundling them costs those particular consumers nothing
 * they weren't already paying. `device` (aliasing useFirmware()'s `profile`
 * field — see src/devices/registry.js's getDevice()) is a frozen singleton
 * from the registry in src/devices/, stable for as long as the connected
 * firmware doesn't change; `capabilities` is useFirmware()'s own useMemo'd
 * resolution. Neither churns identity on its own — only `deviceStatus` does
 * — but nothing here bothers re-memoizing the combined object, because ANY
 * change to deviceStatus already forces a new value every ~500 ms.
 * DeviceControlContext.js is where the stability work actually matters, and
 * it does that work itself rather than relying on this file to hand it
 * anything pre-stabilized.
 */
// Exported for the unit tests' context doubles (tests/utils/contexts.js), which
// provide a value without the serial/firmware hooks behind the real provider.
// Components read it through useDeviceStatusContext(), never directly.
export const DeviceStatusContext = createContext(null);

export function DeviceStatusProvider({ children }) {
  const { deviceStatus } = useDeviceStatus();
  const { version, versionLabel, firmwareType, profile, capabilities } = useFirmware();
  const detection = useFirmwareDetection();

  const value = {
    deviceStatus,
    // Named `device` (not `profile`) to match the vocabulary the device
    // model (src/devices/) is migrating the whole app onto. Not every
    // existing `profile` prop/argument in the codebase has been renamed to
    // match yet. Every consumer imports from src/devices/registry.js
    // directly — the compatibility adapter that used to sit in front of it
    // is gone.
    device: profile,
    capabilities,
    version,
    versionLabel,
    firmwareType,
    detection,
  };

  return (
    <DeviceStatusContext.Provider value={value}>
      {children}
    </DeviceStatusContext.Provider>
  );
}

export function useDeviceStatusContext() {
  const ctx = useContext(DeviceStatusContext);
  if (!ctx) {
    throw new Error('useDeviceStatusContext must be used within a DeviceStatusProvider');
  }
  return ctx;
}
