import { useSyncExternalStore } from 'react';

// Whether the Welcome dialog is open right now. The cookie banner waits for it
// (src/consent/ui/ConsentRoot.js): a modal makes everything behind it inert,
// and a banner nobody can reach is no banner. ShellDialogs writes it in the
// same call that opens or closes Welcome, so a reader never sees the two
// disagree. Plain module store, like sponsorCardStore.js.
let open = false;
const listeners = new Set();

export function setWelcomeOpen(value) {
  if (open === value) return;
  open = value;
  listeners.forEach(listener => listener());
}

const subscribe = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useWelcomeOpen = () => useSyncExternalStore(subscribe, () => open, () => false);
