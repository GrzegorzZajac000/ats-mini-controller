// Leaving for the firmware installer while sharing: the
// installer takes the radio's serial port, so a click that would open
// /<locale>/firmware asks "Stop sharing first?" instead. The click rules
// (modifier keys, new tabs, downloads, other origins, same-page anchors) are
// the installer's own write-lock predicate; this adds the destination check.
import { shouldBlockNavigation } from '@/functions/firmwareWriteLock';
import { routing } from '@/i18n/routing';

const FIRMWARE_PATH = new RegExp(`^/(?:${routing.locales.join('|')})/firmware(?:/|$)`);

/** True when this pathname is the firmware installer (any locale). */
export const isFirmwarePath = pathname => FIRMWARE_PATH.test(pathname ?? '');

/**
 * @param click the same descriptor shouldBlockNavigation takes
 * @returns true when the click would open the installer in this tab.
 */
export function opensInstaller(click) {
  if (!shouldBlockNavigation(click)) return false;
  try {
    return isFirmwarePath(new URL(click.anchor.href, click.currentUrl).pathname);
  } catch {
    return false;
  }
}
