'use client';

// App code (not a port). A tune the stick refused, wherever it was asked
// for: the frequency field, the spectrum (click, drag, wheel, arrows), the
// Signals list, a bookmark, the logbook. SdrService.tune() rolls the VFO
// back and rethrows, so every caller that does not await it
// would otherwise leave an unhandled rejection and say nothing.
//
// One rule for all of them (failureToast.js): a polite warning toast (the
// VFO stays where it was, nothing for the user to act on at once), and one
// toast per VFO while it keeps being refused. Per VFO, not per message: a
// drag asks a different frequency at every step, and a wheel burst or a
// held arrow walks through several, so a per-message rule would still stack
// a toast per step while the stick says no to all of them. The first
// refusal names its frequency; the next one 6 s on names the newest.

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { useDeviceControlContext } from '@/context/DeviceControlContext';
import { showOnce } from './failureToast';
import { useSdrFormat } from './useSdrFormat';

/**
 * Toast `message` as a refused tune of VFO `vfoId`: polite, and nothing
 * more for that VFO within 6 s. Without a VFO the message is its own key
 * (a refused bandwidth: each width says something different).
 */
export function showTuneFailure(showToast, message, vfoId = null) {
  showOnce(showToast, vfoId === null ? `message:${message}` : `tune:${vfoId}`, message);
}

/**
 * The message for a tune a recording cannot hold (the service
 * refuses it with `{ code: 'outsideRecording', fromHz, toHz }` before
 * anything moves): "This recording covers 144.488–145.512 MHz.", in the
 * page's decimal. Null for any other failure. `t` is the SdrTune
 * translator, `fmt` the page's formatters.
 */
export function outsideRecordingMessage(error, t, fmt) {
  if (error?.code !== 'outsideRecording' || !Number.isFinite(error.fromHz) || !Number.isFinite(error.toHz)) return null;
  return t('freq.outsideRecording', { from: fmt.freqMhz(error.fromHz), to: fmt.freqMhz(error.toHz) });
}

/**
 * `guard(work, vfoId, freqHz)`: runs `work` (a tune, or a bookmark that
 * tunes) and resolves true, or false after toasting "Could not tune VFO
 * {id} to {freq} MHz." when it threw or rejected (a recording's band
 * instead when the tune left it). Never rejects.
 */
export function useTuneGuard() {
  const fmt = useSdrFormat();
  const t = useTranslations('SdrTune');
  const { toast: { showToast } } = useDeviceControlContext();
  return useCallback(async (work, vfoId, freqHz) => {
    try {
      await work();
      return true;
    } catch (error) {
      const message = outsideRecordingMessage(error, t, fmt) ?? t('freq.tuneFailed', { id: vfoId, freq: fmt.freqMhz(freqHz) });
      showTuneFailure(showToast, message, vfoId);
      return false;
    }
  }, [showToast, t, fmt]);
}
