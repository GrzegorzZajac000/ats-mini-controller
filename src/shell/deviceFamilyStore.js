import { useSyncExternalStore } from 'react';
import config from '@/const/config';
import { familyById } from '@/devices/families';

// Which receiver family the controller drives: the ATS Mini ('ats', the
// default) or an RTL-SDR stick ('rtlsdr'). A UI-level selection persisted on
// this device (localStorage, listed in the privacy policy) — separate from
// the ATS firmware choice, which is per physical serial device.
//
// Selecting a family applies it as the ConnectionService profile ('rtlsdr'
// is a registered device id; ATS goes back to the default and re-detects on
// the next serial connect), so the whole app — ControllerView's dashboard
// hatch, the status bar, the dock — follows through the existing
// `profileChanged` plumbing. One receiver is active at a time: switching
// disconnects the other family first.
//
// Boot restore cannot run before the first paint (the server renders the ATS
// page and the client must hydrate the same tree), so a returning SDR user
// sees one frame of the ATS page on a full reload before the restore effect
// in DeviceSession flips the profile. Client-side navigation never flashes:
// the session outlives the page.
//
// The ids a stored value may hold are the family table's
// (src/devices/families.js); the two names below stay for the call sites
// that mean exactly these families.
export const DEVICE_FAMILY_ATS = 'ats';
export const DEVICE_FAMILY_RTL_SDR = 'rtlsdr';

const CHANGE = 'ats:device-family-change';

// Also kept in memory: with storage blocked, the choice holds for this visit.
let familyHere = null;

function readStored() {
  try {
    const stored = window.localStorage.getItem(config.sdr.familyStorageKey);
    if (familyById(stored)) return stored;
  } catch {
    // Storage blocked — fall through to the default.
  }
  return config.sdr.familyDefault;
}

/** The selected family ('ats' on the server). */
export function readDeviceFamily() {
  if (familyHere !== null) return familyHere;
  if (typeof window === 'undefined') return config.sdr.familyDefault;
  return readStored();
}

function subscribe(listener) {
  const onStorage = event => {
    if (event.key === config.sdr.familyStorageKey || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGE, listener);
  };
}

export function setDeviceFamily(family) {
  if (!familyById(family)) return;
  familyHere = family;
  try {
    window.localStorage.setItem(config.sdr.familyStorageKey, family);
  } catch {
    // Storage blocked: remembered for this page view only.
  }
  window.dispatchEvent(new Event(CHANGE));
}

/** The selected family, reactive ('ats' on the server). */
export function useDeviceFamily() {
  return useSyncExternalStore(subscribe, readDeviceFamily, () => config.sdr.familyDefault);
}

/** Unit tests only. */
export function resetDeviceFamilyStore() {
  familyHere = null;
}
