import { useSyncExternalStore } from 'react';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import useDemo from '@/demo/useDemo';

// Whether "Share radio" is offered, and if offered why it cannot start yet
// (desktop only,
// disabled with a visible reason when there is no radio, the identity is not
// confirmed, the firmware is Berndt, or the status frame has no volume).
// Desktop is decided by User-Agent Client Hints only: no UA-CH, no entry.

/** → { visible, reason: null | 'demo' | 'noRadio' | 'identity' | 'firmware' | 'noStatus' | 'noVolume' } */
export function shareAvailability({ mobile, demo = false, connected, identityConfirmed, deviceId, statusStream, hasStatus, volume }) {
  if (mobile !== false) return { visible: false, reason: null };
  if (demo) return { visible: true, reason: 'demo' };
  if (!connected) return { visible: true, reason: 'noRadio' };
  if (!identityConfirmed) return { visible: true, reason: 'identity' };
  if (deviceId === 'berndt' || statusStream === 'sparse') return { visible: true, reason: 'firmware' };
  if (!hasStatus) return { visible: true, reason: 'noStatus' };
  if (!Number.isInteger(volume)) return { visible: true, reason: 'noVolume' };
  return { visible: true, reason: null };
}

const noop = () => () => {};
const readMobile = () => (typeof navigator === 'undefined' ? undefined : navigator.userAgentData?.mobile);

/** navigator.userAgentData.mobile: true, false, or undefined without UA-CH (and on the server). */
export function useUaMobile() {
  return useSyncExternalStore(noop, readMobile, () => undefined);
}

/** shareAvailability() for this render's device contexts. Reads the status context: re-renders with every frame. */
export function useShareAvailability() {
  const mobile = useUaMobile();
  const demo = useDemo();
  const { deviceStatus, device, capabilities, detection } = useDeviceStatusContext();
  const { serial } = useDeviceControlContext();
  return shareAvailability({
    mobile,
    demo,
    connected: serial.connected,
    identityConfirmed: Boolean(detection?.identityConfirmed),
    deviceId: device?.id,
    statusStream: capabilities?.statusStream,
    hasStatus: Boolean(deviceStatus),
    volume: deviceStatus?.volume,
  });
}
