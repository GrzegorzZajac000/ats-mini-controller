import { useCallback, useEffect, useState } from 'react';
import { formatFirmwareVersion } from '@/const/firmware';
import { isKnownFork } from '@/const/radioTraits';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { useDeviceStatusContext } from '@/context/DeviceStatusContext';
import useDemo from '@/demo/useDemo';
import { DEVICE_IDS } from '@/devices/registry';
import { newestRelease, parseReleaseVersion } from '@/functions/githubReleases';

// Whether the connected radio runs an official firmware older than the newest
// official release, for the controller's update notice.
//
// Official only, on purpose. Monster reports the upstream version it forked
// from (233M), not a Monster version, and its repository publishes no
// releases; Berndt sends no status frame and publishes no version at all. With
// nothing to compare on either side, any notice for those would be a guess, so
// the identity has to be CONFIRMED as official before anything is fetched.
//
// Other forks pass for official (radioTraits.js). One that has shown it is a
// fork gets no notice; for the rest the banner says what the update replaces.
export const FIRMWARE_RELEASES_PATH = '/api/firmware-releases';

// The dismissed release's version ("2.42"): hiding the notice hides that
// release only, and the next one brings it back. Covered by the privacy
// policy's `ats-mini-` keys ("dismissed hints").
export const FIRMWARE_UPDATE_DISMISSED_KEY = 'ats-mini-firmware-update-dismissed';

// One request per page load, shared by every mount: the controller remounts
// on each trip back from a content page while the radio session lives on, and
// every request here is a Worker invocation. A failure is remembered as
// "nothing newer" for the rest of the load rather than retried.
let newestPromise = null;

function loadNewestRelease() {
  newestPromise ??= fetch(FIRMWARE_RELEASES_PATH)
    .then(res => (res.ok ? res.json() : null))
    .then(newestRelease, () => null);
  return newestPromise;
}

function readDismissed() {
  try {
    return localStorage.getItem(FIRMWARE_UPDATE_DISMISSED_KEY);
  } catch {
    return null;
  }
}

/**
 * @returns {{ current: string, latest: string, url: string, dismiss: () => void } | null}
 *   null while there is nothing to say.
 */
export default function useFirmwareUpdate() {
  const { version, device, detection, deviceStatus } = useDeviceStatusContext();
  const { serial } = useDeviceControlContext();
  const demo = useDemo();
  // `deviceStatus` as well as `connected`: a lost radio clears its status at
  // once, while `connected` and `version` wait for the disconnect to finish.
  const eligible = serial.connected
    && !demo
    && deviceStatus != null
    && detection.identityConfirmed
    && device.id === DEVICE_IDS.ATS_MINI_OFFICIAL
    && !isKnownFork()
    && typeof version === 'number';

  const [newest, setNewest] = useState(null);
  const [dismissed, setDismissed] = useState(readDismissed);

  useEffect(() => {
    if (!eligible) return undefined;
    let live = true;
    loadNewestRelease().then(release => {
      if (live) setNewest(release);
    });
    return () => {
      live = false;
    };
  }, [eligible]);

  const latest = formatFirmwareVersion(parseReleaseVersion(newest?.version));

  const dismiss = useCallback(() => {
    try {
      localStorage.setItem(FIRMWARE_UPDATE_DISMISSED_KEY, latest);
    } catch {
      // Storage blocked: hidden for this visit only.
    }
    setDismissed(latest);
  }, [latest]);

  if (!eligible || latest === null || parseReleaseVersion(newest.version) <= version || dismissed === latest) {
    return null;
  }
  return { current: formatFirmwareVersion(version), latest, url: newest.url, dismiss };
}

/** Unit tests only: forget the answer so the next mount fetches again. */
export function resetFirmwareUpdate() {
  newestPromise = null;
}
