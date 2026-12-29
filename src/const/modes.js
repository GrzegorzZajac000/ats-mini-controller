// Mode facts shared by the parsers, the tuning engine and the formatters.
// Import-free: reachable from the plain-Node suites.
//
// CW is not an official ATS Mini mode. RESONIK (a fork that speaks the official
// protocol and reports the bare upstream version) adds it after AM: received on
// the upper sideband, tuned to 1 Hz like SSB.

/** Modes that tune to 1 Hz through the BFO: LSB, USB and CW. */
export const isSsbMode = mode => mode === 'LSB' || mode === 'USB' || mode === 'CW';

/**
 * The CW tone in Hz for a filter (RESONIK v2.48-r9). The
 * radio shows the station's own frequency and listens this much below it, and
 * the status frame carries the lower one.
 * @param {string|null|undefined} bandwidth - the frame's filter, e.g. "0.5k"
 */
export function cwPitchHz(bandwidth) {
  if (bandwidth === '0.5k') return 500;
  if (bandwidth === '1.0k') return 1000;
  return 700;
}

// The order M steps through, without FM: it is locked on
// VHF and unreachable from any other band.
const MODE_RING = ['LSB', 'USB', 'AM', 'CW'];

export const isRingMode = mode => MODE_RING.includes(mode);

/**
 * The M / m presses from one mode to another, or a count of 0 when there is
 * nothing to press. Between LSB, USB and AM the route never wraps past AM:
 * that is where a radio with CW has one mode more, and going through USB is
 * right on every radio.
 * @returns {{dir: 'next'|'prev', count: number}}
 */
export function modeRoute(from, to) {
  const a = MODE_RING.indexOf(from);
  const b = MODE_RING.indexOf(to);
  if (a < 0 || b < 0 || a === b) return { dir: 'next', count: 0 };
  if (from !== 'CW' && to !== 'CW') return { dir: b > a ? 'next' : 'prev', count: Math.abs(b - a) };
  const n = MODE_RING.length;
  const forward = (b - a + n) % n;
  return forward <= n - forward ? { dir: 'next', count: forward } : { dir: 'prev', count: n - forward };
}
