'use client';

// App code (not a port).
// The decoders as the Decoders tab reads them
// (the useRds model): the run list on 'sdrDecoders' (emitted at once on a
// start, a stop or a status change, with its stats at most once a second) and
// each run's output on 'sdrDecoder:<id>' (a new object per publish, at most
// four a second, one for a map). Read from the service itself, never through
// sdrSettings, and only while the surface that shows them is shown
// (useStoreWhileShown): a closed phone sheet or a hidden tab costs nothing.

import { useCallback, useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';
import { useStoreWhileShown } from '../surfaceShown';

export { useDecodersAvailable } from '../useDecodersAvailable';

const NO_RUNS = Object.freeze([]);

function subscribeRuns(onChange) {
  eventBus.on('sdrDecoders', onChange);
  return () => eventBus.off('sdrDecoders', onChange);
}
const getRuns = () => getService()?.getDecoderRuns?.() ?? NO_RUNS;
const getServerRuns = () => NO_RUNS;

/**
 * The running decoders: frozen `[{ id, titleKey, legalClass, tap, target,
 * status, reason?, rateHz, runsIn, msgsPerSec, drops, cpuShare }]`, the same
 * array until a value changes. Not gated: the tab's structure (which cards
 * exist) must hold while it is hidden, and it changes at most once a second.
 */
export function useDecoderRuns() {
  return useSyncExternalStore(subscribeRuns, getRuns, getServerRuns);
}

const getNull = () => null;

/** A run's last output (`{ id, legalClass, status, view, atMs }`, frozen) or null, while shown. */
export function useDecoderOutput(id) {
  const subscribe = useCallback(onChange => {
    const event = `sdrDecoder:${id}`;
    eventBus.on(event, onChange);
    return () => eventBus.off(event, onChange);
  }, [id]);
  const getSnapshot = useCallback(() => getService()?.getDecoderOutput?.(id) ?? null, [id]);
  return useStoreWhileShown(subscribe, getSnapshot, getNull);
}
