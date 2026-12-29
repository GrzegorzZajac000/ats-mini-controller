'use client';

import { useEffect, useRef } from 'react';
import eventBus from '@/class/EventBus';
import { isDemo } from '@/demo/demoState';
import { formatFrequencyForMode } from '@/const/bands';
import { useLogEntry } from '@/hooks/useLogbook';
import { t as translate } from '@/i18n/t';

/**
 * "Log it" (H key or a LogEntryButton) snapshots the current reception into
 * the SWL logbook. useLogEntry() must be called from exactly one place (see
 * that hook's own header comment: it owns the sole EiBi/geolocation
 * subscription used for logging): the controls section that renders the
 * log button calls this. `deviceStatus` is read via a ref, not a
 * dependency, so the listener keeps a stable identity across ~2 Hz status
 * frames instead of re-subscribing every tick.
 */
export default function useLogEntryListener({ deviceStatus, showToast }) {
  const deviceStatusRef = useRef(deviceStatus);
  useEffect(() => { deviceStatusRef.current = deviceStatus; }, [deviceStatus]);
  const { logCurrent } = useLogEntry();
  useEffect(() => {
    const handleLogEntry = async () => {
      // An invented reception never enters the logbook or the public feed.
      if (isDemo()) {
        showToast(translate('Controller.status.demoUnavailable'), 'info');
        return;
      }
      const status = deviceStatusRef.current;
      try {
        const result = await logCurrent(status);
        if (result.added) {
          showToast(
            translate('home.logged', {
              freq: formatFrequencyForMode(status.frequencyHz, status.mode),
              mode: status.mode,
            }),
            'success', 4000
          );
        } else if (result.reason === 'duplicate') {
          showToast(translate('home.loggedDuplicate'), 'warning', 4000);
        } else if (result.reason === 'cleared') {
          // A Clear-log confirmed while this write was in flight discarded
          // the entry (LogbookService's generation check) — say so rather
          // than blaming the device status.
          showToast(translate('home.loggedCleared'), 'warning', 4000);
        } else {
          showToast(translate('home.loggedNoFrame'), 'error', 4000);
        }
      } catch {
        // IndexedDB write rejected (quota exhausted, DB blocked by another
        // tab, …) — logCurrent/logbookService surface nothing in this case,
        // so without this the user would press H and see no feedback at all.
        showToast(translate('home.loggedSaveFailed'), 'error', 6000);
      }
    };
    eventBus.on('logbook:logRequest', handleLogEntry);
    return () => eventBus.off('logbook:logRequest', handleLogEntry);
  }, [logCurrent, showToast]);
}
