'use client';

import { useEffect, useSyncExternalStore } from 'react';

// The "Panels" tiles of the mobile More sheet belong to the controller (they
// open its side panels and dialogs), but the sheet is site chrome, on every
// page. The controller registers its tiles while mounted; elsewhere the list
// is empty and the sheet leaves the section out. A registration may name the
// section too (the RTL-SDR workspace: "Radio tools"); the sheet says "Panels"
// otherwise. Tiles and heading come and go together.

let items = [];
let heading = null;
const listeners = new Set();
const emit = () => { for (const listener of listeners) listener(); };

const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export function useMorePanels() {
  return useSyncExternalStore(subscribe, () => items, () => items);
}

/** The registered section heading, or null (the sheet's own "Panels"). */
export function useMorePanelsHeading() {
  return useSyncExternalStore(subscribe, () => heading, () => null);
}

/**
 * Register tiles [{ id, label, icon, onSelect, pressed?, disabled? }] for as long as the caller is mounted.
 * @param {object} [options]
 * @param {string} [options.heading] the section's heading instead of "Panels"
 */
export function useRegisterMorePanels(next, { heading: title = null } = {}) {
  useEffect(() => {
    items = next;
    heading = title;
    emit();
    return () => {
      if (items === next) {
        items = [];
        heading = null;
        emit();
      }
    };
  }, [next, title]);
}
