'use client';

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';
import { UNLOCKED } from '@/services/volumeLock';

// { locked, level }: whether the radio volume is locked while the radio is
// shared (src/services/volumeLock.js). Every volume control reads this to
// show itself as unavailable, with the reason; the lock itself is enforced in
// ConnectionService whatever the UI does.
function subscribe(listener) {
  eventBus.on('volumeLock', listener);
  return () => eventBus.off('volumeLock', listener);
}

export default function useVolumeLock() {
  return useSyncExternalStore(subscribe, () => serialService.volumeLock ?? UNLOCKED, () => UNLOCKED);
}
