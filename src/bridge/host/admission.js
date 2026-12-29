// Online-guessing limits for one shared room: after 5
// consecutive failed password attempts every further attempt waits 1, 2, 4 …
// up to 60 s; after 100 consecutive failures (the NIST SP 800-63B-4 ceiling)
// the room admits nobody until the host stops and shares again. A success
// resets the count. `now` is a monotonic clock in milliseconds.
export const BACKOFF_AFTER = 5;
export const LOCK_AFTER = 100;
export const MAX_DELAY_S = 60;

/** Seconds to wait after the `failures`-th consecutive failure (0 below the threshold). */
export const delayAfter = failures => (failures < BACKOFF_AFTER ? 0 : Math.min(MAX_DELAY_S, 2 ** (failures - BACKOFF_AFTER)));

export function createAdmission() {
  let failures = 0;
  let blockedUntil = 0;
  return {
    /**
     * Whether a join may start its password check now:
     * { ok: true } | { ok: false, reason: 'busy', retryAfter } | { ok: false, reason: 'full', locked: true }.
     * 'full' is what a locked room tells guests (they see "no free place").
     */
    check(now) {
      if (failures >= LOCK_AFTER) return { ok: false, reason: 'full', locked: true };
      if (now < blockedUntil) return { ok: false, reason: 'busy', retryAfter: Math.ceil((blockedUntil - now) / 1000) };
      return { ok: true };
    },
    /** Records a failed attempt; retryAfter (seconds) is set once backoff applies. */
    fail(now) {
      failures += 1;
      const delay = delayAfter(failures);
      blockedUntil = delay ? now + delay * 1000 : 0;
      return { locked: failures >= LOCK_AFTER, ...(delay ? { retryAfter: delay } : {}) };
    },
    succeed() { failures = 0; blockedUntil = 0; },
    get failures() { return failures; },
    get locked() { return failures >= LOCK_AFTER; },
  };
}
