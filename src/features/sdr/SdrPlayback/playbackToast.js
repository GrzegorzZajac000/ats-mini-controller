// App code (not a port). What a refused transport call says: the
// façade (SdrService#playPlayback … #setPlaybackSpeed) never rejects and
// answers { ok: false, reason }. The bar's controls show the standing
// reasons themselves (aria-disabled + the visible line), so a toast is for
// a press that got through anyway (a key, a race with a capture starting):
// polite and once per action and reason in 6 s (showOnce), since J / L and
// a slider drag ask again and again.

import { showOnce } from '../failureToast';

/** The SdrPlayback message key for a refusal of `action` ('play' | 'seek' | 'loop' | 'speed'). */
export function refusalKey(action, reason) {
  if (reason === 'notFile') return 'refused.notFile';
  if (action === 'seek' && reason === 'recording') return 'refused.seekRecording';
  if (action === 'speed' && reason === 'recording') return 'refused.speedRecording';
  if (action === 'speed' && reason === 'scanning') return 'refused.speedScanning';
  return 'refused.other';
}

/**
 * Toast a refusal (`t` = useTranslations('SdrPlayback')); nothing for
 * { ok: true }. A rejection (never expected) counts as 'other'.
 */
export function toastPlayback(showToast, t, action, result) {
  if (result?.ok) return;
  const key = refusalKey(action, result?.reason);
  showOnce(showToast, `sdr-playback:${action}:${key}`, t(key));
}

/** Run a façade call and toast its refusal; returns the promise of the result. */
export function guardPlayback(showToast, t, action, call) {
  let pending;
  try {
    pending = Promise.resolve(call());
  } catch (error) {
    pending = Promise.reject(error);
  }
  return pending.then(
    result => {
      toastPlayback(showToast, t, action, result);
      return result;
    },
    () => {
      toastPlayback(showToast, t, action, null);
      return { ok: false, reason: 'other' };
    },
  );
}
