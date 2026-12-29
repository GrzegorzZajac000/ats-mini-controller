// App code (not a port). How the recording toasts speak:
// one rule for every surface that starts, stops or reports a
// capture (the R key, the rail's Start/Stop, the VFO bar's Record, the
// engine's auto-stops). An expected refusal or stop (no stick, a capture
// already running, IQ without a folder, the time or size limit, a rate
// change, the filter measurement) keeps the warning look but is announced
// politely, in the toast stack's status region. Only a failure the user
// must act on interrupts, as an alert: a write that failed, a folder that
// refused it. A press while a stopped capture's files are still being
// finished is told so, politely and once while it repeats.

import { showOnce } from './failureToast';

const ALERT_REASONS = new Set(['writeError', 'folderDenied']);

/** Toast `message` for a refusal or auto-stop `reason` (an engine/service code). */
export function showRecordingToast(showToast, message, reason) {
  if (ALERT_REASONS.has(reason)) showToast(message, 'warning');
  else showToast(message, 'warning', undefined, null, { live: 'polite' });
}

/** "Still saving the recording…" (`t`: SdrRecording): a Record press while a stopped capture is finished. */
export function showStillSaving(showToast, t) {
  showOnce(showToast, 'recording:saving', t('stillSaving'), 'info');
}

/**
 * The refusal toast for a `toggleRecording()` / `startRecording()` result
 * (SdrRecording `startError.*`); nothing for a success, the "still
 * saving" note for a press that found the files still being finished. A
 * reason without its own text, or a toggle that threw (`result` null),
 * says the write failed.
 */
export function toastStartRefusal(showToast, t, result) {
  if (result?.ok === true) {
    if (result.saving) showStillSaving(showToast, t);
    return;
  }
  const key = `startError.${result?.reason}`;
  if (result && t.has(key)) showRecordingToast(showToast, t(key), result.reason);
  else showRecordingToast(showToast, t('startError.writeError'), 'writeError');
}
