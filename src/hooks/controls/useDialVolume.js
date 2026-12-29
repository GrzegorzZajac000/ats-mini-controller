'use client';

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import serialService from '@/services/SerialService';

// { tripped, restoring }: whether the radio's dial turned out to control the
// volume (official 2.49+ "Dial: Volume", src/services/dialGuard.js). The
// refusal itself is enforced in ConnectionService whatever the UI does.
const IDLE = Object.freeze({ tripped: false, restoring: false });

function subscribe(listener) {
  eventBus.on('dialVolume', listener);
  return () => eventBus.off('dialVolume', listener);
}

export default function useDialVolume() {
  return useSyncExternalStore(subscribe, () => serialService.dialVolume ?? IDLE, () => IDLE);
}
