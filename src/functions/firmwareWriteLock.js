// The one decision behind the firmware installer's navigation lock: given a
// click that happened somewhere on the page while a flash write is in flight,
// does letting it through risk unmounting the wizard?
//
// WHY THIS IS ITS OWN MODULE. `busy` disables every BUTTON in the wizard but
// no LINK anywhere on the page, and next-intl's <Link> is a client-side route
// change — the document never unloads, so `beforeunload` never fires; React
// just unmounts the wizard, whose cleanup effect calls
// flasherService.disconnect() and closes the port in the middle of
// writeFlash(). That truncates the application image on a three-file write
// and the BOOTLOADER on a merged one, which is the case the recovery guide
// says needs BOOT/RESET buttons some boards do not have. It is silent: the
// component is gone, so WRITE_FAILED never renders.
//
// The blocking itself is three lines of DOM in FirmwareWizard.js. What is
// worth testing is the EXCLUSIONS — every one of them is a click that must
// keep working, and getting one wrong breaks something the user needs
// precisely while a write is running. The backup's own download link is the
// sharpest: it is an <a download href="blob:…">, it is the only copy of the
// image the radio had before this write, and blocking it would take away the
// way back at the exact moment the way back matters. So the predicate lives
// here, in plain-Node-reachable form (relative `.js` imports, no imports at
// all), and scripts/test-firmware.mjs drives every exclusion for real rather
// than matching a pattern in the component's source.

/**
 * @typedef {{ href: string|null, target: string|null, hasDownload: boolean }} AnchorDescriptor
 * @typedef {{ defaultPrevented?: boolean, button?: number, metaKey?: boolean,
 *             ctrlKey?: boolean, shiftKey?: boolean, altKey?: boolean,
 *             anchor?: AnchorDescriptor|null, currentUrl?: string }} ClickDescriptor
 */

/**
 * @param {ClickDescriptor} click a plain description of a click — the caller
 *   reads it off the real MouseEvent so nothing here needs a DOM.
 * @returns {boolean} true when this click must be cancelled.
 */
export function shouldBlockNavigation(click) {
  if (!click || typeof click !== 'object') return false;

  // Something downstream already handled it (a component's own onClick that
  // called preventDefault). Cancelling again would be harmless, but claiming
  // "navigation blocked" about a click that was never going to navigate is
  // not — the user gets a warning about an action they did not take.
  if (click.defaultPrevented) return false;

  // Middle and right clicks, and any modified click, open a new tab or
  // window (or, on Alt, start a download) and leave THIS document — and with
  // it the running write — exactly where it is. `button` defaults to 0 so a
  // descriptor built from a synthetic click is treated as a plain left click.
  if ((click.button ?? 0) !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;

  const anchor = click.anchor;
  if (!anchor || typeof anchor.href !== 'string' || anchor.href === '') return false;

  // The backup download. `download` means the browser saves the target
  // instead of navigating to it, so nothing unmounts — and this is the one
  // link on the page that must never stop working mid-write.
  if (anchor.hasDownload) return false;

  // `target` opens somewhere else; this document survives. Covers the
  // release-asset and GitHub links, which are already target="_blank".
  if (anchor.target && anchor.target !== '_self') return false;

  const base = typeof click.currentUrl === 'string' ? click.currentUrl : '';
  let url;
  let here;
  try {
    here = new URL(base);
    url = new URL(anchor.href, here);
  } catch {
    // No usable current URL, or an href that is not a URL at all. Refusing
    // to block is the safe default: a false block is a dead page with no
    // explanation, while a missed one still has `beforeunload` behind it for
    // anything that leaves the document.
    return false;
  }

  // mailto:, tel:, blob:, javascript: — none of them is a route change.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;

  // Cross-origin means a full document navigation, which fires
  // `beforeunload` — the browser's own confirmation prompt is a better
  // answer there than silently eating the click.
  if (url.origin !== here.origin) return false;

  // A pure fragment jump within the same document changes no route and
  // unmounts nothing.
  if (url.hash && url.pathname === here.pathname && url.search === here.search) return false;

  return true;
}

// --- the shared "device is busy" flag ------------------------------------
//
// The click guard above only sees clicks on anchors. Two ways off this page
// are not clicks on anchors at all, and both unmount the wizard just as
// effectively:
//
//   - SiteHeader's language <select>, whose onChange calls router.replace().
//     There is no anchor for `closest('a[href]')` to find, and no unload for
//     `beforeunload` to catch.
//   - the browser's Back/Forward buttons, which fire `popstate`.
//
// SiteHeader is a global component that must not import the wizard, so the
// phase lives here — the module that already owns this one question — and
// the wizard publishes into it while the radio is being read or written.
//
// Deliberately a module-level variable rather than React state: the readers
// are outside the wizard's tree, and they need the answer synchronously
// inside an event handler, before deciding whether to navigate.

/** @type {'backup'|'write'|null} */
let devicePhase = null;

/**
 * Publish the phase the radio is currently in, or null when it is idle. Only
 * the installer calls this, and it MUST clear on unmount — a stuck phase
 * would block navigation across the whole site with no way to undo it.
 * @param {'backup'|'write'|null} phase
 */
export function setDeviceBusyPhase(phase) {
  devicePhase = phase === 'backup' || phase === 'write' ? phase : null;
}

/**
 * @returns {'backup'|'write'|null} the phase in flight, for callers that are
 *   about to navigate away and need to ask the user first.
 */
export function getDeviceBusyPhase() {
  return devicePhase;
}

export default shouldBlockNavigation;
