import { useSyncExternalStore } from 'react';

// The radio dock's two pieces of shared state:
//
// - collapsed: whether the desktop dock was folded down to its rail. A
//   functional preference kept on this device (localStorage, no cookie,
//   listed in the privacy policy); absent means open, the default. Only the
//   docked desktop form reads it: the tablet overlay and the phone sheet
//   always start closed.
// - present: whether a dock is on the page right now, so the site header
//   (outside the radio session) can offer "Skip to radio controls".
export const RADIO_DOCK_KEY = 'ats-mini-radio-dock';
export const RADIO_DOCK_ID = 'radio-dock';
// <html data-radio-dock="docked|rail|bar">: the dock's shape, for the
// stylesheets whose layout depends on the width it takes (breakpoints'
// below-wide-page) or the space its phone bar covers.
export const RADIO_DOCK_ATTRIBUTE = 'data-radio-dock';
const CHANGE = 'ats:radio-dock-change';

// Also kept in memory: with storage blocked, the choice holds for this visit.
let collapsedHere = null;
let present = false;
const presenceListeners = new Set();

export function readRadioDockCollapsed() {
  if (collapsedHere !== null) return collapsedHere;
  try {
    return window.localStorage.getItem(RADIO_DOCK_KEY) === 'collapsed';
  } catch {
    return false;
  }
}

function subscribeCollapsed(listener) {
  const onStorage = event => { if (event.key === RADIO_DOCK_KEY || event.key === null) listener(); };
  window.addEventListener('storage', onStorage);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(CHANGE, listener);
  };
}

export function setRadioDockCollapsed(collapsed) {
  collapsedHere = collapsed;
  try {
    // Written only when the user toggles; open is the default, so it is
    // stored as the absence of the key.
    if (collapsed) window.localStorage.setItem(RADIO_DOCK_KEY, 'collapsed');
    else window.localStorage.removeItem(RADIO_DOCK_KEY);
  } catch {
    // Storage blocked: remembered for this page view only.
  }
  window.dispatchEvent(new Event(CHANGE));
}

/** Whether the desktop dock is folded to its rail (false on the server). */
export function useRadioDockCollapsed() {
  return useSyncExternalStore(subscribeCollapsed, readRadioDockCollapsed, () => false);
}

export function setRadioDockPresent(value) {
  if (present === value) return;
  present = value;
  presenceListeners.forEach(listener => listener());
}

function subscribePresence(listener) {
  presenceListeners.add(listener);
  return () => presenceListeners.delete(listener);
}

/** Whether a radio dock is on the page (false on the server). */
export function useRadioDockPresent() {
  return useSyncExternalStore(subscribePresence, () => present, () => false);
}

/** Unit tests only. */
export function resetRadioDockStore() {
  collapsedHere = null;
  present = false;
}
