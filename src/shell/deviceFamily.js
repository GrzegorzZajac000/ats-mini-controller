import connectionService from '@/services/ConnectionService';
import { getService } from '@/sdr/sdrStore';
import { familyById, familyOfProfile } from '@/devices/families';
import { DEFAULT_DEVICE_ID } from '@/devices/registry';
import { setDeviceFamily } from './deviceFamilyStore';

/**
 * Switch the receiver family the app drives (the device switcher's
 * radiogroup). Only one receiver is
 * connected at a time in a tab: switching disconnects the other family
 * first, then applies the new one as the ConnectionService profile, so the
 * whole app follows through the existing `profileChanged` plumbing
 * (ControllerView's dashboard hatch, the status bar, the dock).
 *
 * ATS → RTL applies the registered 'rtlsdr' device. RTL → ATS applies the
 * default and lets the next serial connect re-detect — the per-device
 * firmware choice (Berndt confirmations included) persists in its own
 * storage and reseeds that detection; it is never cleared by a family
 * switch. Clicking the already-active family persists the selection and
 * changes nothing else, so a confirmed Berndt profile is never clobbered
 * by re-selecting ATS.
 *
 * @param {string} family a family id of src/devices/families.js ('ats' | 'rtlsdr')
 * @returns {Promise<boolean>} false only for an unknown family id.
 */
export async function switchDeviceFamily(family) {
  const target = familyById(family);
  if (!target) return false;
  // The family the profile says is running (an ATS firmware profile is the
  // serial family's, whichever was detected).
  const active = familyOfProfile(connectionService.profile?.id);
  // The store is the selection of record: persisted even when the profile
  // already matches, because a fresh load restores from it before any
  // `profileChanged` has ever fired.
  setDeviceFamily(target.id);
  if (active === target) return true;
  // One receiver at a time: stop the session of the family being left, by
  // its kind (families.js).
  if (active.kind === 'serial') {
    if (connectionService.connected) {
      try {
        await connectionService.disconnect();
      } catch {
        // Already gone — the profile switch below still applies.
      }
    }
  } else {
    // Not awaited (see DeviceOptions.choose): the menu closes at once.
    // Through the light store, never SdrService itself (this module is in
    // every page's header): a switch made before the engine ever loaded
    // has no session to stop.
    getService()?.disconnect();
  }
  connectionService.setProfile(target.profileDeviceId ?? DEFAULT_DEVICE_ID, { silent: true });
  return true;
}
