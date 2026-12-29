'use client';

// App code (not a port). What the receiver can do, for the SDR panels: the
// SourceCapabilities descriptor the service publishes in its settings
// snapshot (`settings.capabilities`: the open stick's, or the
// RTL-SDR static capabilities while no stick is known), or, before the
// engine has published a snapshot at all (no engine loaded), the static
// capabilities, so the idle Source panel, the lost state and the stick-gone
// state render exactly as they did before the device
// abstraction.
//
// Panels gate rows and ranges on it (`caps.gain.stages`, `caps.hf`,
// `caps.sampleRates`, `caps.maxTuneHz`…) instead of naming the RTL2832U, an
// R8xx tuner or a Blog V4. Read from the light store with
// useSyncExternalStore, not through useSdr(): the session context changes on
// every 'sdrSettings' and 'sdrVfos', and every reader of it re-renders with
// it. The descriptor is frozen and referentially stable (the service builds
// it again only when an input changes, e.g. the HF setting), so this hook
// wakes its component only then.

import { useSyncExternalStore } from 'react';
import { getSnapshot, subscribe } from '@/sdr/sdrStore';
import { RTLSDR_STATIC_CAPABILITIES, rtlsdrCapabilities } from '@/sdr/sources/rtlsdr/rtlsdrCapabilities.js';

// What the service publishes (every settings snapshot carries it);
// a snapshot without it (a test engine, an older one) falls back to what the
// session's own facts say: an open Blog V4 must not get the classic stick's
// direct-sampling rows. rtlsdrCapabilities() returns the same object for
// the same inputs (its own memo, by value), so a settings or status event that changes
// neither the identity nor the HF setting keeps the reference, and
// useSyncExternalStore re-renders nothing. No device: the static ones.
function getCapabilities() {
  const { settings, deviceInfo } = getSnapshot();
  if (settings?.capabilities) return settings.capabilities;
  return deviceInfo ? rtlsdrCapabilities(deviceInfo, settings) : RTLSDR_STATIC_CAPABILITIES;
}
// The server never loads the engine.
const getServerCapabilities = () => RTLSDR_STATIC_CAPABILITIES;

/** @returns {import('@/sdr/sources/capabilities.js').SourceCapabilities} frozen */
export function useSdrCapabilities() {
  return useSyncExternalStore(subscribe, getCapabilities, getServerCapabilities);
}

export default useSdrCapabilities;
