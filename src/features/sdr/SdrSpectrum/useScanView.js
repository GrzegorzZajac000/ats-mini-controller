'use client';

// App code (not a port). What the spectrum shows of a running scan:
// the state, the held frequency, whether the sweep hops, and the plan's
// span. useScan() ticks up to four times a second with progress and level;
// the spectrum draws none of that, so it reads through this selector, whose
// snapshot is the SAME object until one of these fields changes.

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { getService } from '@/sdr/sdrStore';
import { SCAN_IDLE } from '../useScan';

const IDLE_VIEW = Object.freeze({ state: 'idle', holdFreqHz: null, hops: false, fromHz: null, toHz: null, stepHz: null });
let cached = IDLE_VIEW;

const subscribe = onChange => {
  eventBus.on('sdrScan', onChange);
  return () => eventBus.off('sdrScan', onChange);
};

function getSnapshot() {
  const scan = getService()?.scan ?? SCAN_IDLE;
  const next = {
    state: scan.state,
    holdFreqHz: scan.hold?.freqHz ?? null,
    hops: scan.hops === true,
    fromHz: scan.fromHz ?? null,
    toHz: scan.toHz ?? null,
    stepHz: scan.stepHz ?? null,
  };
  const same = Object.keys(next).every(key => cached[key] === next[key]);
  if (!same) cached = Object.freeze(next);
  return cached;
}

/** { state, holdFreqHz, hops, fromHz, toHz, stepHz }; changes on a transition, never on progress. */
export function useScanView() {
  return useSyncExternalStore(subscribe, getSnapshot, () => IDLE_VIEW);
}
