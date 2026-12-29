// Per-device persistence for a confirmed firmware profile — keyed by the
// USB vendor+product id or the Bluetooth device id (see
// UsbSerialTransport.getDeviceKey / BleTransport.getDeviceKey), so the
// FirmwareDetector's confirmation banner (Berndt) appears once per physical
// device, not once per browser tab or every reconnection.
//
// The profile id is the ONLY thing stored. A baud rate was stored here too,
// and that was the bug: a rate persisted per device outlives every deploy,
// so a browser that once wrote 9600 would keep opening that device at 9600
// forever, unreachable by any correction to the device's own constant. The
// rate now comes from the registry at open time
// (UsbSerialTransport.connect), which a deploy CAN correct. Any baudRate
// left in an existing record is dropped on read below.
//
// SSR-guarded: ConnectionService is a module-level singleton constructed on
// every render pass, including the server one for this 'use client' page's
// initial HTML, where `window`/`localStorage` do not exist — same guard
// shape as useSerial.js's transport-choice persistence.
//
// Relative import with an explicit `.js` extension, not the `@/` alias:
// this module resolves under plain Node's own ESM resolution (reached from
// the plain-Node test suite, scripts/test-devices.mjs, transitively via
// ConnectionService.js), without relying on
// scripts/firmware-test-loader.mjs — the loader hook that suite registers
// to reach every OTHER `@/`-aliased module. See src/devices/registry.js
// for the established pattern. `@/` still works fine for every OTHER
// (bundled) caller of this file.
import { DEVICE_IDS } from '../devices/registry.js';

const STORAGE_PREFIX = 'ats-mini-firmware-profile:';

// The set of ids this build even KNOWS about. A hand-edited or
// wrongly-written localStorage value must not seed the detector CONFIRMED —
// the "never downgrade" rule (see FirmwareDetector.js) would then protect
// that garbage forever, with no further probe and no further ask. A
// DECLARED-but-not-yet-REGISTERED id is still accepted here on purpose:
// that is a legitimate, temporary state, and ConnectionService.setProfile's
// own refusal (resolveDeviceForSwitch) is what keeps it from ever applying
// the wrong command map.
const DECLARED_IDS = new Set(Object.values(DEVICE_IDS));

/**
 * @param {string|null} deviceKey
 * @returns {{profileId: string, checkedAt?: number}|null} `checkedAt`: epoch
 *   ms when a person last confirmed or kept this choice (FirmwareDetector's
 *   RECHECK_AFTER_MS); absent on records written before it existed and on a
 *   provisional choice (made from the silence or unidentified banner).
 */
export function readPersistedFirmwareChoice(deviceKey) {
  if (!deviceKey || typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + deviceKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed.profileId !== 'string' || !parsed.profileId) return null;
    if (!DECLARED_IDS.has(parsed.profileId)) return null;
    // Rebuilt field by field, never returned as parsed: an older record may
    // still carry a baudRate, and passing it through would keep pinning the
    // open rate long after the device constant was corrected.
    return Number.isFinite(parsed.checkedAt)
      ? { profileId: parsed.profileId, checkedAt: parsed.checkedAt }
      : { profileId: parsed.profileId };
  } catch {
    return null;
  }
}

/**
 * @param {string|null} deviceKey
 * @param {{profileId: string, checkedAt?: number}} choice - without
 *   `checkedAt` the choice is due for a re-check on the next connection
 *   (ConnectionService.confirmProfile's `provisional`).
 */
export function writePersistedFirmwareChoice(deviceKey, choice) {
  if (!deviceKey || typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_PREFIX + deviceKey, JSON.stringify(choice));
  } catch {
    // localStorage unavailable (private mode) — detection still works this
    // session, it just re-asks on the next connection.
  }
}

/**
 * The "not this firmware?" escape hatch — see
 * ConnectionService.resetFirmwareChoice, the sole caller. Before this
 * existed, nothing anywhere cleared a persisted choice, so a wrong one
 * (automatic or explicit) was permanent without devtools.
 * @param {string|null} deviceKey
 */
export function clearPersistedFirmwareChoice(deviceKey) {
  if (!deviceKey || typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(STORAGE_PREFIX + deviceKey);
  } catch {
    // localStorage unavailable — nothing was persisted in the first place.
  }
}
