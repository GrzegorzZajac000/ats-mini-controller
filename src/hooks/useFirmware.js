'use client';
import { useState, useEffect, useMemo } from 'react';
import eventBus from '@/class/EventBus';
import {
  getFirmwareType,
  formatFirmwareVersion,
} from '@/const/firmware';
import { DEVICE_IDS, getDevice } from '@/devices/registry';
import connectionService from '@/services/ConnectionService';

/**
 * Tracks the connected device's firmware version, active profile and the
 * capabilities resolved for that version. Resets on disconnect. The one-time
 * "detected" terminal log lives in SerialService so it fires exactly once
 * per connection regardless of how many components mount this hook.
 *
 * `capabilities` is always `profile.resolveCapabilities(version)` — the
 * RESOLVED object for the version currently being reported, never the
 * profile's static `capabilities` field. A module-level frozen object can't
 * know a runtime version, so that static field is only a conservative
 * pre-2.34 baseline; a 2.38 device must see fast tuning turned on, a 2.30
 * device must not. Before any status frame arrives (version is null),
 * resolveCapabilities(null) computes the same conservative values as that
 * static baseline, so consumers see no difference pre-connection.
 *
 * `profileId` has TWO sources, not one. A `serialLog` frame alone is not
 * enough: a sparse-status profile (Berndt) may go a long time — or, with
 * the `noserial` file on the device, indefinitely — without emitting one
 * at all, even once WireDecoder's aggregator wiring is in place. Without a
 * second source, confirming Berndt would leave every consumer of this hook
 * (ControlButtons, ThemeEditorModal, MemorySidebar, ScannerModal) reading
 * the OFFICIAL profile's capabilities — theme editor/calibration/sleep/
 * spectrum-scanner all still visible, Berndt's own extra controls never
 * appearing — for however long it took a fragment to show up, which could
 * be never. `profileChanged` (ConnectionService.setProfile, the ONLY place
 * the facade's active profile changes) is that second source: it fires the
 * moment ANY path applies a profile — the silent official<->monster
 * auto-switch, an explicit user confirmation, or a returning device
 * restored from a persisted per-device choice at connect time — not just
 * the ones that happen to also emit a status frame.
 */
export default function useFirmware() {
  const [version, setVersion] = useState(null);
  // Starts from the live profile, not null: the providers remount on a
  // language switch while ConnectionService keeps its profile, and
  // setProfile() with the same id emits no `profileChanged`. From null an
  // RTL-SDR session (which sends no status frames to correct it) fell back
  // to the official ATS device until a reload (pinned in
  // tests/unit/sdrLazyService.test.js). SSR-safe: on the server and on a
  // fresh load the service holds the default profile, which is what null
  // resolved to anyway, so hydration renders the same tree.
  const [profileId, setProfileId] = useState(() => connectionService.profile?.id ?? null);

  useEffect(() => {
    const handleSerialLog = data => {
      const v = data?.version;
      if (typeof v === 'number' && !Number.isNaN(v)) {
        setVersion(prev => (prev === v ? prev : v));
      }
      const pid = data?.profileId;
      if (typeof pid === 'string' && pid) {
        setProfileId(prev => (prev === pid ? prev : pid));
      }
    };
    const handleProfileChanged = data => {
      const pid = data?.profileId;
      if (typeof pid === 'string' && pid) {
        setProfileId(prev => (prev === pid ? prev : pid));
      }
    };
    const handleConnectionChange = connected => {
      if (!connected) {
        setVersion(null);
        // The serial link closing says nothing about an RTL-SDR session:
        // switching ATS → RTL-SDR closes the ATS port, and a transport that
        // announces the close after the RTL-SDR profile applied used to drop
        // the session back to the official ATS device.
        setProfileId(connectionService.profile?.id === DEVICE_IDS.RTL_SDR ? DEVICE_IDS.RTL_SDR : null);
      }
    };

    eventBus.on('serialLog', handleSerialLog);
    eventBus.on('profileChanged', handleProfileChanged);
    eventBus.on('connectionChange', handleConnectionChange);
    return () => {
      eventBus.off('serialLog', handleSerialLog);
      eventBus.off('profileChanged', handleProfileChanged);
      eventBus.off('connectionChange', handleConnectionChange);
    };
  }, []);

  // getDevice() falls back to the default device for a null/unknown id, so
  // this is safe before the first status frame names one.
  const profile = getDevice(profileId);
  // Memoized so the reference stays stable across renders that don't change
  // profile/version (status frames arrive ~2 Hz; consumers like ControlButtons
  // are memoized and shouldn't be forced to re-render by a fresh object here).
  const capabilities = useMemo(() => profile.resolveCapabilities(version), [profile, version]);

  return {
    version,
    versionLabel: formatFirmwareVersion(version),
    firmwareType: getFirmwareType(version),
    profile,
    capabilities,
  };
}
