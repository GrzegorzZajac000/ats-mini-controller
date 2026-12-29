// What a screenshot shows, for its caption: the radio falls silent during a
// capture, so the frequency is read from the first status frame after it. If
// something was sent to the radio in between, that frame may already describe
// another frequency; then the caption is kept only when the frame before the
// capture said the same. Otherwise there is none: no guess on a picture people
// pass on.
//
// Kept outside React on purpose: it hears every status frame, and the hook that
// owns the gallery must not hold state the stream writes
// (scripts/test-devices.mjs). Whoever shares an image asks for its facts then.
import config from '../const/config.js';

const same = (a, b) => Boolean(a && b) && a.frequencyHz === b.frequencyHz && a.mode === b.mode;

export function createShotFacts() {
  let last = null;
  let before = null;
  let changed = false;
  let awaiting = null;
  const known = new Map();
  return {
    /** What the image taken at `timestamp` shows, or undefined. */
    of: timestamp => known.get(timestamp),
    /** A capture starts. */
    start() {
      before = last;
      changed = false;
      awaiting = null;
    },
    /** A command or a tune went to the radio. */
    changed() {
      changed = true;
    },
    /** The image of the capture arrived and is in the gallery under `timestamp`. */
    landed(timestamp) {
      awaiting = timestamp;
    },
    /** The radio is gone: nothing that comes later belongs to the image. */
    reset() {
      last = null;
      awaiting = null;
    },
    /** A status frame: the first one after an image settles what it shows. */
    frame(frame) {
      last = frame;
      if (awaiting === null) return;
      const timestamp = awaiting;
      awaiting = null;
      if (!Number.isFinite(frame?.frequencyHz) || (changed && !same(before, frame))) return;
      const { frequencyHz, mode, bandName, rssi, snr } = frame;
      known.set(timestamp, { freqHz: frequencyHz, mode, bandName, rssi, snr });
      // As many as the gallery holds; the oldest go first, as there.
      if (known.size > config.screenshot.galleryMaxItems) known.delete(known.keys().next().value);
    },
  };
}

/** The one the app uses: fed by useScreenshot, read when an image is shared. */
export default createShotFacts();
