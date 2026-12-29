// Per-transport write spacing for firmwares that accept one command per
// idle window.
//
// Berndt's dispatch arms a one-shot flag only after >5 s of serial
// silence, and every gated handler clears it again: the first command
// after the window opens runs, a second one sent inside the window is
// swallowed with zero bytes out and no error. Spacing writes is therefore
// a correctness requirement on that device, not a politeness one.
//
// Import-free and clock-injected, in the same style and for the same
// reason as cancelScreenshot.js: the plain-Node suite
// (scripts/test-devices.mjs) drives this directly with numbers instead of
// waiting on real timers, and the arithmetic is the part worth testing.
//
// The core is a monotonic ticket dispenser, NOT a "has enough time passed
// since the last write?" check. Two independent doors write to a
// transport — `sendCommand` through the shared CommandQueue and
// `writeRaw` straight through — and both may be inside their own await
// when the next caller arrives. A since-check would tell both callers
// "clear to send", and they would land inside one window with one of them
// silently dropped. Stamping the reservation at reserve time instead means
// each caller gets its own slot and simply waits longer.
//
// One pacer per transport instance, never a module singleton: the gap is a
// property of the connected device, and a shared instance would leak one
// device's pacing into every other connection (the same reason
// CommandQueue is deliberately left alone).

// How many writes may be waiting for their slot before the next one is
// refused. Beyond this a paced device accumulates a backlog measured in
// tens of seconds that the user cannot see or cancel; refusing with a
// reason is honest, queueing is not.
//
// The count must be taken where the burst ARRIVES — before the shared
// CommandQueue, not inside it. CommandQueue runs one task at a time, so a
// depth check inside a queued callback never sees more than one waiter
// while the real backlog grows behind it, uncapped and cancellable only by
// disconnecting.
export const PACED_MAX_PENDING = 2;

// A refused write must not look like a completed one: the transports throw
// this from `writeRaw` and ProtocolProbe — whose whole purpose is an
// accurate record of what left the wire — tests for it rather than counting
// the write as sent. The message is passed in because this file stays
// import-free (no `t`); the transport supplies the translated text.
export const PACED_REFUSAL_NAME = 'PacedWriteRefusedError';

export function createPacedRefusal(message) {
  const err = new Error(message);
  err.name = PACED_REFUSAL_NAME;
  err.pacedRefusal = true;
  return err;
}

export function isPacedRefusal(err) {
  return Boolean(err && err.pacedRefusal === true);
}

/**
 * Whether an automatic, un-asked-for write may go out on a profile
 * declaring this gap. On a paced device the first window belongs to the
 * user's first click: a bootstrap write both consumes it and stamps the
 * schedule, so the click behind it waits out a full gap for output nothing
 * decodes.
 * @param {number|null|undefined} commandGapMs
 * @returns {boolean}
 */
export function allowsUnpromptedWrite(commandGapMs) {
  return !(commandGapMs > 0);
}

/**
 * The gap that applies to the next write: the active profile's own, or an
 * externally imposed floor, whichever is longer.
 *
 * One definition for both transports and the UI. The floor exists because
 * `_reserveWrite` reads the ACTIVE profile, which is official's 0 for as
 * long as nobody knows what is on the other end — so a radio whose identity
 * never resolved had every user-initiated write go out unpaced while the app
 * was telling the user the opposite (see firmwareIdentityPacing.js).
 * @param {{profileGapMs: number|null|undefined, floorMs: number|null|undefined}} args
 * @returns {number}
 */
export function effectiveGapMs({ profileGapMs, floorMs }) {
  return Math.max(profileGapMs || 0, floorMs || 0);
}

export function createWritePacer() {
  // Absolute time of the most recently HANDED OUT slot, not of the last
  // completed write.
  let lastWriteAt = null;
  let pending = 0;

  return {
    /**
     * Claim the next write slot and report how long the caller must wait
     * before writing. `gapMs` of 0 (every device except Berndt) returns 0
     * without reading or stamping the clock, so unpaced devices keep their
     * exact existing timing.
     * @param {number} nowMs - caller's clock reading
     * @param {number} gapMs - minimum spacing between writes
     * @returns {number} ms to wait before writing
     */
    reserveSlot(nowMs, gapMs) {
      if (!gapMs) return 0;
      const due = lastWriteAt === null ? nowMs : lastWriteAt + gapMs;
      const at = Math.max(nowMs, due);
      lastWriteAt = at;
      return at - nowMs;
    },

    /**
     * Treat `nowMs` as if a write had just been handed a slot, so the next
     * reservation waits a full gap.
     *
     * For the one case an unpaced history is not a blank one: a radio
     * identified as official (gap 0, nothing stamped) that the user then
     * overrides to a paced firmware. The DEVICE stamped its own gate on
     * every line it received regardless of what the app thought it was
     * talking to, so the first paced write must not assume an open window.
     * Seeding conservatively costs one gap after a deliberate profile
     * override; not seeding costs a silently swallowed command.
     * @param {number} nowMs
     */
    seed(nowMs) {
      lastWriteAt = nowMs;
    },

    /**
     * Count this caller as waiting. Returns the new depth so the caller can
     * compare it against PACED_MAX_PENDING and refuse — deliberately not a
     * boolean, so the refusal message can name the depth.
     * @returns {number}
     */
    reserve() {
      pending += 1;
      return pending;
    },

    /** Drop one waiter, after its write or after a refusal. */
    release() {
      if (pending > 0) pending -= 1;
    },

    get pendingCount() {
      return pending;
    },

    /**
     * Forget the schedule entirely. Called on disconnect beside
     * commandQueue.clear(): the next connection's first command must not
     * wait out a window that belongs to a radio that is no longer there.
     */
    reset() {
      lastWriteAt = null;
      pending = 0;
    },
  };
}
