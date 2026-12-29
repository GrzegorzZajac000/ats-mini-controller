// Device registry. A device is a frozen, side-effect-free description of
// one piece of hardware's wire protocol and dashboard layout (see
// Device.js for the shape). Consumers ask for a device through
// getDevice()/listDevices() rather than importing a device class directly,
// so adding a new device never touches a call site outside this file.
//
// Relative imports with an explicit `.js` extension: reachable from the
// plain-Node suite (scripts/test-devices.mjs), which has no resolver for
// the `@/` alias.
import { AtsMiniOfficial } from './atsMini/AtsMiniOfficial.js';
import { AtsMiniMonster } from './atsMini/AtsMiniMonster.js';
import { AtsMiniBerndt } from './atsMini/AtsMiniBerndt.js';
import { RtlsdrDevice } from './rtlsdr/RtlsdrDevice.js';

export const DEVICE_IDS = Object.freeze({
  ATS_MINI_OFFICIAL: 'official',
  ATS_MINI_MONSTER: 'monster',
  ATS_MINI_BERNDT: 'berndt',
  RTL_SDR: 'rtlsdr',
});

export const DEFAULT_DEVICE_ID = DEVICE_IDS.ATS_MINI_OFFICIAL;

// Registry order is declaration order, and listDevices() preserves it.
// Each instance is constructed once and frozen here — see Device.js's own
// header comment for why no device instance may hold mutable state.
const REGISTRY = Object.freeze([
  Object.freeze(new AtsMiniOfficial()),
  Object.freeze(new AtsMiniMonster()),
  Object.freeze(new AtsMiniBerndt()),
  Object.freeze(new RtlsdrDevice()),
]);

const BY_ID = new Map(REGISTRY.map(device => [device.id, device]));

/**
 * Look up a device by id. Unknown ids fall back to the default device.
 * Safe for read-only/parsing use where SOME device object is always
 * needed. NOT safe for an explicit device SWITCH — see
 * resolveDeviceForSwitch below.
 * @param {string} id
 * @returns {import('./Device.js').Device} Never null/undefined.
 */
export function getDevice(id) {
  return BY_ID.get(id) || BY_ID.get(DEFAULT_DEVICE_ID);
}

/**
 * Resolve a device for an explicit switch/confirm request. Unlike
 * getDevice() (which silently falls back to the default for any unknown
 * id), applying a device the caller explicitly asked for must never
 * silently substitute a different one while reporting success. Refuses
 * (returns null) for any id that does not resolve to itself.
 * @param {string} id
 * @returns {import('./Device.js').Device|null}
 */
export function resolveDeviceForSwitch(id) {
  const device = getDevice(id);
  return device.id === id ? device : null;
}

/**
 * All registered devices, in registry order.
 * @returns {import('./Device.js').Device[]}
 */
export function listDevices() {
  return REGISTRY;
}
