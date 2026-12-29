import { useSyncExternalStore } from 'react';

// What the site chrome needs to know about a running radio share, without
// loading the bridge code: whether sharing is on, how many guests listen and
// whether the sharing panel is open, and whether sharing is starting or
// stopping (`busy`), whether the audio input (`audioLost`) or the room's
// signaling (`signalingLost`) is down, and whether the host muted this tab's
// own playback (`tabMuted`, applied by AudioPanel, which owns the <audio>).
// The status-bar / header chip shows it and points at the panel with
// aria-controls. Published by the bridge's host
// controller (src/features/bridge/hostController.js), which is loaded only
// when the user opens "Share radio". Events the chip and the Radio tools menu
// emit instead of importing that code: 'bridge:open' (the Share dialog) and
// 'bridge:togglePanel' (payload true to open, undefined to toggle).
export const BRIDGE_PANEL_ID = 'bridge-sharing-panel';
const INITIAL = Object.freeze({ active: false, guests: 0, panelOpen: false, busy: false, audioLost: false, signalingLost: false, tabMuted: false });

let state = INITIAL;
const listeners = new Set();

export function setBridgeState(patch) {
  const next = { ...state, ...patch };
  if (Object.keys(next).every(key => next[key] === state[key])) return;
  state = Object.freeze(next);
  listeners.forEach(listener => listener());
}

export const getBridgeState = () => state;

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** { active, guests, panelOpen, busy, audioLost, signalingLost, tabMuted } (busy: sharing is starting or stopping; inactive on the server). */
export function useBridgeState() {
  return useSyncExternalStore(subscribe, getBridgeState, () => INITIAL);
}

/** Unit tests only. */
export function resetBridgeStore() {
  state = INITIAL;
}
