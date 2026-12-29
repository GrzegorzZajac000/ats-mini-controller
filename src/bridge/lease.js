// One guest controls at a time. The first intent while the
// lease is free takes it; it frees on release, on disconnect, or after
// LEASE_IDLE_MS without an intent. The host is never part of the lease.
import { LEASE_IDLE_MS } from './protocol.js';

export function createLease({ idleMs = LEASE_IDLE_MS } = {}) {
  let holder = null;
  let lastAt = 0;
  const expire = now => { if (holder !== null && now - lastAt >= idleMs) holder = null; };
  return {
    /** { ok: true, took } when guestId may act now, else { ok: false, holder }. */
    claim(guestId, now) {
      expire(now);
      if (holder === null) { holder = guestId; lastAt = now; return { ok: true, took: true }; }
      if (holder === guestId) { lastAt = now; return { ok: true, took: false }; }
      return { ok: false, holder };
    },
    release(guestId) { if (holder === guestId) { holder = null; return true; } return false; },
    /** The host takes control back; returns who lost it. */
    revoke() { const was = holder; holder = null; return was; },
    holder(now) { expire(now); return holder; },
  };
}
