// App code (not a port). The one rule for a toast that a repeated action
// would repeat: a refused tune, a setting the stick would not take, a press
// on a capture that is still being saved. The first one shows (polite: the
// thing that failed stays as it was, nothing for the user to act on at
// once), and the same `key` stays quiet for 6 s after it: a held key, a
// wheel burst, a drag or a slider asks again and again, and a stack of the
// same news would push the useful toasts out. The caller picks the key: one
// per VFO for tunes (every drag step asks a new frequency), one per setting
// for the Source controls. The memory is kept per toast queue (its
// showToast), so two pages, or two tests, never silence each other.

export const REPEAT_MS = 6000;
const lastShown = new WeakMap();

/** Toast `message` politely, unless `key` was toasted on this queue within the last 6 s. */
export function showOnce(showToast, key, message, type = 'warning') {
  const now = Date.now();
  let shown = lastShown.get(showToast);
  if (!shown) {
    shown = new Map();
    lastShown.set(showToast, shown);
  }
  const at = shown.get(key);
  if (at !== undefined && now - at < REPEAT_MS) return false;
  shown.set(key, now);
  showToast(message, type, REPEAT_MS, null, { live: 'polite' });
  return true;
}
