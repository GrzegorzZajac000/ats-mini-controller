// Plain module (no hooks): the layout's pre-paint script imports the key on
// the server. The hook is useSponsorCardDismissed.js.
//
// "Hide" on the sponsor card is remembered on this device, for every place
// the card appears (controller sidebar, More sheet, tablet drawer, guides).
// localStorage only: no cookie, nothing sent anywhere. The pre-paint script
// (src/shell/appearance/appearanceScript.js) reads the same key and sets
// <html data-sponsor-card="dismissed">, so a prerendered card that this
// visitor hid never paints.
export const SPONSOR_CARD_KEY = 'ats-mini-sponsor-card-dismissed';
export const SPONSOR_CARD_ATTRIBUTE = 'data-sponsor-card';
const CHANGE = 'ats:sponsor-card-change';

// Also kept in memory: with storage blocked, "Hide" still holds for this page.
let dismissedHere = false;

export function readSponsorCardDismissed() {
  if (dismissedHere) return true;
  try {
    return window.localStorage.getItem(SPONSOR_CARD_KEY) === '1';
  } catch {
    return false;
  }
}

export function subscribeSponsorCard(listener) {
  const onStorage = event => { if (event.key === SPONSOR_CARD_KEY || event.key === null) listener(); };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGE, listener);
  };
}

export function dismissSponsorCard() {
  dismissedHere = true;
  try {
    window.localStorage.setItem(SPONSOR_CARD_KEY, '1');
  } catch {
    // Storage blocked: remembered for this page view only.
  }
  document.documentElement.setAttribute(SPONSOR_CARD_ATTRIBUTE, 'dismissed');
  window.dispatchEvent(new Event(CHANGE));
}

/** Unit tests only. */
export function resetSponsorCardDismissed() {
  dismissedHere = false;
}
