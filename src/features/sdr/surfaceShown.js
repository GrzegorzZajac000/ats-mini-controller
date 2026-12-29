'use client';

// App code (not a port). Whether the surface a component sits in is shown:
// the settings rail and the side panel stay mounted when they are collapsed
// or closed (a remount would cancel a filter measurement and lose a
// typed scan range), `hidden`, and a hidden surface must not keep rendering
// for values that tick. Its readers of ticking stores (the 10 Hz levels, the
// auto dB range, the recording progress, the scanner's progress) listen only
// while `useSurfaceShown()` is true; hidden, they keep the value they last
// read and resubscribe, reading the latest, when the surface shows again.
// Outside a surface (the tune card, a test rendering a body alone) it is
// always true.

import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from 'react';
import { getLevelsSnapshot, getServerLevelsSnapshot, subscribeLevels } from '@/sdr/sdrStore';

const SurfaceShownContext = createContext(true);

/** Provided by SdrSettingsRail and SdrSidePanel: `value` is "not hidden". */
export const SurfaceShownProvider = SurfaceShownContext.Provider;

/** @returns {boolean} the surface this sits in is shown (true outside one) */
export function useSurfaceShown() {
  return useContext(SurfaceShownContext);
}

const LISTEN_TO_NOTHING = () => () => {};

/**
 * useSyncExternalStore that listens only while the surface is shown. Hidden,
 * nothing wakes it (a render for another reason still reads the snapshot).
 */
export function useStoreWhileShown(subscribe, getSnapshot, getServerSnapshot = getSnapshot) {
  const shown = useSurfaceShown();
  return useSyncExternalStore(shown ? subscribe : LISTEN_TO_NOTHING, getSnapshot, getServerSnapshot);
}

/** The per-VFO levels (10 Hz while streaming), while the surface is shown. */
export function useLevelsWhileShown() {
  return useStoreWhileShown(subscribeLevels, getLevelsSnapshot, getServerLevelsSnapshot);
}

function ShownReader({ useValue, onValue }) {
  const value = useValue();
  useLayoutEffect(() => {
    onValue(value);
  }, [value, onValue]);
  return null;
}

/**
 * For a ticking hook whose subscription cannot be reached (useRecordingsLive,
 * the scanner's useScan / useActivity): renders nothing, runs `useValue` only
 * while the surface is shown and hands each value to `onValue` (a state
 * setter), before paint. Hidden, the reader is not mounted: nothing listens,
 * and the owner keeps the last value. The owner's own elements stay: only
 * this empty reader comes and goes. `useValue` must be one stable function.
 */
export function ReadWhileShown({ useValue, onValue }) {
  return useSurfaceShown() ? <ShownReader useValue={useValue} onValue={onValue} /> : null;
}
