'use client';

import { useSyncExternalStore } from 'react';
import eventBus from '@/class/EventBus';
import { useSdr } from '../SdrProvider/SdrProvider';

function subscribe(listener) {
  eventBus.on('sdrDbRange', listener);
  return () => eventBus.off('sdrDbRange', listener);
}

/**
 * The dB range the spectrum paints (auto tracks, once holds, manual obeys).
 * The auto measurement ticks twice a second on its own channel
 * (`sdrDbRange`), not through sdrSettings, so only the components that
 * paint or show the range re-render for it; mode and manual edits still
 * arrive with the settings.
 */
export default function useDbRange() {
  const { service } = useSdr();
  // Subscribed for the re-render; the range itself is the service's.
  useSyncExternalStore(subscribe, () => service?.measuredDbRange ?? null, () => null);
  return service.effectiveDbRange();
}
