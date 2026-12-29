// The phone controller is the Radio view; Tune, Memory and Stations open as
// bottom sheets over it (MobileSheet). Which one is open lives in the URL hash
// (#tune), so the dock's "All slots" link and a reload land on it. The RTL-SDR
// workspace uses the same store for its own sheets: Tune and Stations (the
// ATS names, reused), Bookmarks, Scanner and Receiver settings; on
// tablets the settings overlay and the side drawer are open exactly while
// their view is, so a rotation keeps them open as the phone's sheets. Opening a
// sheet from the Radio view adds ONE history entry, so Back (the Android back
// gesture) closes the sheet instead of leaving the page; switching sheets
// replaces it; closing goes back over the entry the app added, or just clears
// the hash when the sheet came from a link or a reload. The ?f= and ?probe=1
// query parameters are untouched. Next.js keeps its own router fields in
// history.state, so every write copies the current state.

export const VIEWS = Object.freeze(['radio', 'tune', 'memory', 'stations', 'bookmarks', 'scanner', 'settings']);
export const DEFAULT_VIEW = 'radio';
// The two sheets the Memory & stations aside serves.
export const SIDEBAR_SHEETS = Object.freeze(['memory', 'stations']);
const CHANGE = 'ats:view-change';
// Marks the history entry this module pushed for a sheet.
const MARK = 'atsSheet';

export function viewFromHash(hash) {
  const name = (hash || '').replace(/^#/, '');
  return VIEWS.includes(name) ? name : DEFAULT_VIEW;
}

export function readView() {
  return typeof window === 'undefined' ? DEFAULT_VIEW : viewFromHash(window.location.hash);
}

export function subscribeView(listener) {
  window.addEventListener('hashchange', listener);
  window.addEventListener('popstate', listener);
  window.addEventListener(CHANGE, listener);
  return () => {
    window.removeEventListener('hashchange', listener);
    window.removeEventListener('popstate', listener);
    window.removeEventListener(CHANGE, listener);
  };
}

function urlFor(view) {
  const url = new URL(window.location.href);
  url.hash = view === DEFAULT_VIEW ? '' : view;
  return url;
}

const notify = () => window.dispatchEvent(new Event(CHANGE));

/** Open a sheet: a new history entry from the Radio view, a replacement from another sheet. */
export function openView(view) {
  if (!VIEWS.includes(view) || view === DEFAULT_VIEW) {
    closeView();
    return;
  }
  const current = readView();
  if (current === view) return;
  const state = window.history.state ?? {};
  if (current === DEFAULT_VIEW) window.history.pushState({ ...state, [MARK]: true }, '', urlFor(view));
  else window.history.replaceState(state, '', urlFor(view));
  notify();
}

/** Close whatever sheet is open; Back over our own entry, else clear the hash. */
export function closeView() {
  if (readView() === DEFAULT_VIEW) return;
  if (window.history.state?.[MARK]) {
    window.history.back();
    return;
  }
  window.history.replaceState(window.history.state, '', urlFor(DEFAULT_VIEW));
  notify();
}

/**
 * Tell every reader to look at the hash again. Next's client navigation (a
 * link to /#bookmarks from a guide) renders the new page first and writes its
 * URL afterwards, with pushState from an insertion effect: no hashchange, no
 * popstate, so a reader that rendered in that commit kept the old view. The
 * BottomBar calls this once the navigation has committed.
 */
export function syncView() {
  notify();
}

/** Kept for callers that pick a view by name (Cockpit's "All slots"). */
export function setView(view) {
  if (view === DEFAULT_VIEW) closeView();
  else openView(view);
}
