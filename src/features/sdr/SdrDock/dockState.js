'use client';

// App code (not a port). The dock's small pieces of module state,
// kept outside React so a remount (the language switch) keeps them:
//
// - the loss the user closed the dock for ("Close panel"): keyed on its
//   `error.at`, so the dock stays away for THAT loss only and is back with
//   the next RUNNING (which forgets it) or the next loss;
//
// (The master mute's level to give back is masterVolumeMemory.js, shared
// with the receiver page's strip.)
// Plus the dock's light readers of the session: whether a capture is
// running (a boolean over the recordings list, so the rail's REC dot renders
// on a start or a stop, never on the progress ticks).

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';

let dismissedAt = null;
const listeners = new Set();
const subscribeDismissed = listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The `error.at` of the loss "Close panel" hid the dock for, or null. */
export function useDismissedLoss() {
  return useSyncExternalStore(subscribeDismissed, () => dismissedAt, () => null);
}

export function setDismissedLoss(at) {
  if (dismissedAt === at) return;
  dismissedAt = at;
  for (const listener of [...listeners]) listener();
}

function subscribeRecordings(onChange) {
  eventBus.on('sdrRecordings', onChange);
  eventBus.on('sdrSettings', onChange);
  return () => {
    eventBus.off('sdrRecordings', onChange);
    eventBus.off('sdrSettings', onChange);
  };
}
const isRecording = () => (getService()?.recordings ?? []).some(rec => rec.status === 'active');

/** Whether a capture runs (true while its files are finished too). */
export function useRecordingNow() {
  return useSyncExternalStore(subscribeRecordings, isRecording, () => false);
}

/** Unit tests only. */
export function resetDockState() {
  dismissedAt = null;
  for (const listener of [...listeners]) listener();
}
