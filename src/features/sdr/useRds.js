'use client';

// App code (not a port). The active VFO's RDS decode, as the two places that
// show it read it: the Output bar's RDS tab and the VFO bar's glance line.
// The decode changes up to twice a second while a station is tuned (the
// decoder's own throttle), so it travels on its own channel, 'sdrRds', not on
// 'sdrSettings': through the settings it re-rendered every SDR panel at that
// rate (the rule that gave the auto dB range 'sdrDbRange' and
// SdrSpectrum/useDbRange.js). Only the components that call this hook wake
// for a decode.
//
// Read from the service itself, like useRecordingsLive: SdrService replaces
// `rds` with a new object on every publish and never edits it, and
// `rdsSupported` is a boolean, so each is its own snapshot. Read them, never
// write them.

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';

function subscribe(onChange) {
  eventBus.on('sdrRds', onChange);
  return () => eventBus.off('sdrRds', onChange);
}

// No engine loaded yet: no decode, and nothing known against the capture.
const getRds = () => getService()?.rds ?? null;
const getSupported = () => getService()?.rdsSupported ?? true;
const getServerRds = () => null;
const getServerSupported = () => true;

/**
 * @returns {{ rds: object|null, supported: boolean }} `rds`: the decode
 *   (RdsSnapshot + `vfoId`, the VFO it was decoded for) or null; `supported`:
 *   false while the capture is too narrow for the 57 kHz subcarrier.
 */
export default function useRds() {
  const rds = useSyncExternalStore(subscribe, getRds, getServerRds);
  const supported = useSyncExternalStore(subscribe, getSupported, getServerSupported);
  return { rds, supported };
}
