'use client';

// App code (not a port). A Source setting the stick would not take: the
// sample rate (the select, and the strip's "Use {rate}"), the HF path, decimation, gain
// (mode, slider, the advanced stages), the RTL AGC, the PPM correction (the
// field and the calibration's Apply), the tuner bandwidth and the converter
// offset. Each setter writes to the stick, and a USB error rejects it; the
// controls call them from event handlers that do not await, so every one
// would leave an unhandled rejection and say nothing. SdrService.writeSetting
// puts the old value back and publishes it, so the control already shows
// what the service holds; this says why, once (failureToast.js): a slider
// drag the stick refuses asks a dozen times.

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { showOnce } from './failureToast';

/**
 * `guard(key, work, message)`: runs `work` (a setter call) and resolves
 * true, or false after a polite toast when it threw or rejected: `message`,
 * else SdrSource `failed.{key}`. Never rejects. `key` is also the dedupe
 * key: one toast per setting while it keeps failing (a select changes at
 * every arrow key).
 */
export function useSettingGuard() {
  const t = useTranslations('SdrSource');
  const { toast: { showToast } } = useDeviceControlContext();
  return useCallback(async (key, work, message = null) => {
    try {
      await work();
      return true;
    } catch {
      showOnce(showToast, `setting:${key}`, message ?? t(`failed.${key}`));
      return false;
    }
  }, [showToast, t]);
}
