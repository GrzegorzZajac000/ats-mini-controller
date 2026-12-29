// App code (not a port).
// The publish cadence the host keeps:
// a decoder's snapshot is read at most 4 times a second (once a
// second for an entry with a map view: a map redraws whole), the run list's
// stats go out at most once a second; a start, a stop and a status change
// go out at once.

export const PUBLISH_MS = 250;
export const MAP_PUBLISH_MS = 1000;
export const STATS_MS = 1000;
/** A run reads "decoding" while a message came in this recently, else "listening". */
export const DECODING_HOLD_MS = 10_000;
/** The message rate looks back this far. */
export const RATE_WINDOW_MS = 10_000;

/**
 * How long a run reads "decoding" after a message: for a slotted entry two
 * slots, so its status does not flip in the quiet part of every slot.
 */
export function decodingHoldFor(entry) {
  return Math.max(DECODING_HOLD_MS, 2 * (entry.slotMs ?? 0));
}

/** The rate's window: for a slotted entry four slots, so it never falls to 0 between the bursts. */
export function rateWindowFor(entry) {
  return Math.max(RATE_WINDOW_MS, 4 * (entry.slotMs ?? 0));
}

/** How often this entry's snapshot is read. */
export function publishIntervalFor(entry) {
  return entry.views.includes('map') ? MAP_PUBLISH_MS : PUBLISH_MS;
}
