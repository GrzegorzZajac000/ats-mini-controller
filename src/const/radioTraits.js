// What the connected radio has given away about itself. Forks of the official
// firmware speak its protocol and report its bare version, so nothing says
// "I am RESONIK"; a CW mode or a band the official table lacks does.
//
// Relative imports: reachable from the plain-Node suites.
import { BAND_ORDER } from './bands.js';

const OFFICIAL_BANDS = new Set(BAND_ORDER.map(b => b.name));

let cwSeen = false;
let extraBandSeen = false;

/** From every status frame and memory slot line, before anyone hears of it. */
export function noteRadio({ mode, band }) {
  if (mode === 'CW') cwSeen = true;
  if (band && !OFFICIAL_BANDS.has(band)) extraBandSeen = true;
}

/** A new connection: maybe another radio, or another firmware on it. */
export function forgetRadio() {
  cwSeen = false;
  extraBandSeen = false;
}

export const hasCwMode = () => cwSeen;
export const hasExtraBands = () => extraBandSeen;
/** True only with proof; a fork that shows neither trait reads as official. */
export const isKnownFork = () => cwSeen || extraBandSeen;
