'use client';

// App code (not a port). Whether the side panel (Bookmarks, Stations,
// Scanner) is open, for controls outside the workspace that toggle it: the
// tablet strip's "Bookmarks, stations and scanner" button lives in the status
// strip, another React subtree. The workspace publishes it: on desktop
// the panel is not collapsed, on a tablet the drawer is open (the view is
// one of its tabs); false while there is no workspace grid.

import { useSyncExternalStore } from 'react';

/** The side panel's <aside> id (`aria-controls` of its toggles). */
export const SIDE_PANEL_ID = 'sdr-side-panel';

let open = false;
const listeners = new Set();

const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const read = () => open;
const readServer = () => false;

/** The workspace only. */
export function setSidePanelOpen(value) {
  const next = Boolean(value);
  if (next === open) return;
  open = next;
  for (const listener of [...listeners]) listener();
}

/** @returns {boolean} the drawer (tablet) or the panel (desktop) is open */
export function useSidePanelOpen() {
  return useSyncExternalStore(subscribe, read, readServer);
}
