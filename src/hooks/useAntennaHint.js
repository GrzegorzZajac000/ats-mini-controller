'use client';

import { useEffect, useRef, useState } from 'react';
import config from '@/const/config';

const { rssiBelow, sustainMs, storageKey } = config.signal.antennaHint;

/**
 * Antenna-upgrade hint: proactive, so it must be quiet and dismissible. It
 * shows only after the RSSI has stayed in the "very weak" band continuously
 * for `sustainMs` (any stronger frame resets the clock and hides it), and a
 * dismissal is persisted so it never nags again. Shared by the current UI's
 * DeviceStatusPanel and the redesign's radio display.
 */
export default function useAntennaHint(deviceStatus) {
  const [dismissed, setDismissed] = useState(
    () => {
      if (typeof window === 'undefined') return true;
      try { return window.localStorage.getItem(storageKey) === 'true'; } catch { return true; }
    }
  );
  const [show, setShow] = useState(false);
  const lowSinceRef = useRef(null);

  useEffect(() => {
    // Status frames are an external stream (~2 Hz while connected); deriving
    // the sustained-low-signal state from them is an external-event response,
    // not render-derived state. Keyed on the frame object (fresh identity per
    // frame), not on the RSSI value: a dead antenna can report a CONSTANT
    // low value, which would never re-fire a value-keyed effect.
    const rssi = deviceStatus?.rssi;
    if (rssi == null || rssi >= rssiBelow) {
      // Disconnected or signal recovered: reset the clock and hide the hint.
      lowSinceRef.current = null;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setShow(false);
      return;
    }
    const now = Date.now();
    if (lowSinceRef.current == null) lowSinceRef.current = now;
    if (now - lowSinceRef.current >= sustainMs) {
      setShow(true);
    }
  }, [deviceStatus]);

  const dismiss = () => {
    setDismissed(true);
    setShow(false);
    try { window.localStorage.setItem(storageKey, 'true'); } catch {}
  };

  return { visible: show && !dismissed, dismiss };
}
