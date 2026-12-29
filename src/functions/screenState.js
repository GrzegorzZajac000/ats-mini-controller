/**
 * What the radio display card shows: the last screenshot or the live
 * imitation drawn from status frames (2026-10-06).
 *
 * - Auto-capture ON: the latest screenshot, except right after the switch
 *   went on: until a capture taken after that lands, the imitation (the old
 *   image may be stale).
 * - Auto-capture OFF (also radios without the switch): the imitation. A
 *   capture that lands meanwhile (manual) stays on the card until the
 *   radio's state changes.
 *
 * Pure: `nextScreenState` takes the previous tracker state and the current
 * inputs and returns the next one (the same object when nothing changed),
 * `showsScreenshot` reads the verdict from it.
 */

// The fields of a status frame that the screen shows and the user changes,
// on the radio or here. Not RSSI, SNR, voltage, tuning capacitor or any meter.
const STATE_FIELDS = ['frequencyHz', 'mode', 'bandName', 'stepIdx', 'bandwidthIdx', 'agcIdx', 'volume', 'bandCal', 'bfo'];

/** A short string that changes exactly when one of the user-set fields does. */
export function screenStateKey(status) {
  if (!status) return '';
  let key = '';
  for (const field of STATE_FIELDS) key += `${status[field] ?? ''}|`;
  return key;
}

export const INITIAL_SCREEN_STATE = Object.freeze({
  auto: null, seq: 0, fresh: false, manual: false, baseline: '',
});

/**
 * @param {object} prev  previous tracker state (INITIAL_SCREEN_STATE at first)
 * @param {{auto: boolean, seq: number, hasShot: boolean, key: string}} input
 *   auto: auto-capture is on; seq: counts captures that landed with an image;
 *   hasShot: a screenshot exists; key: screenStateKey of the current frame.
 */
export function nextScreenState(prev, { auto, seq, hasShot, key }) {
  // First look (mount): an image already there counts only with auto on.
  if (prev.auto === null) return { auto, seq, fresh: false, manual: false, baseline: '' };
  let { fresh, manual, baseline } = prev;
  if (auto !== prev.auto) {
    if (auto) fresh = true;
    else manual = false;
  }
  if (seq !== prev.seq) {
    if (auto) fresh = false;
    else { manual = true; baseline = key; }
  }
  if (!hasShot) { manual = false; }
  if (!auto && manual && key !== baseline) manual = false;
  if (fresh === prev.fresh && manual === prev.manual && baseline === prev.baseline
    && auto === prev.auto && seq === prev.seq) return prev;
  return { auto, seq, fresh, manual, baseline };
}

export function showsScreenshot(state, { auto, hasShot }) {
  if (!hasShot) return false;
  return auto ? !state.fresh : state.manual;
}

/**
 * The tracker's last state, kept outside the card: the card unmounts with a
 * trip to another page while the radio session lives on, and a manual capture
 * must not turn into the imitation just because the card was remounted.
 */
export const screenStateMemory = { value: INITIAL_SCREEN_STATE };
