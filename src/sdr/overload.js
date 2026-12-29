// App code (not a port). The ADC overload verdict, read
// from the share of samples on the converter's rails over the last 2 s that
// the service's 2 Hz health carries as `clipped` (getStats().clippedFraction,
// ClipMeter in src/sdr/dsp/converters.js). Pure: no DOM, no imports, so the
// strip, the dock and plain Node read the same rule.
//
// Hardware campaign 2026-10-16 (one R820T stick) and 2026-10-24: next to
// a strong FM station the old manual 38.6 dB default clipped 74 % of the
// samples, and the tuner AGC (Auto) clipped 66–76 %, with nothing on screen;
// the best SNR there was at 14.4 dB of gain and clipping started at 20.7 dB.
// Clipping is not subtle when it matters: a clean stream sits at 0 %.

// On from 0.5 % of the last 2 s on a rail: well above a stray full-scale
// sample, well below the tens of percent the campaign found.
export const OVERLOAD_ON = 0.005;
// Off only once the window is quiet below 0.1 % ...
export const OVERLOAD_OFF = 0.001;
// ... for three health polls in a row (1.5 s at 2 Hz), so a strong station
// keyed on and off does not toggle the badge with every transmission.
export const OVERLOAD_CLEAR_POLLS = 3;

const OFF = Object.freeze({ on: false, quiet: 0 });

/**
 * The next verdict, from the previous one (null at the start) and this
 * poll's clipped share. `quiet` counts the polls in a row below OVERLOAD_OFF
 * while on. A poll without a count (a source that does not count, the idle
 * health after a stop) is never an overload and ends one.
 *
 * @param {{ on: boolean, quiet: number } | null} prev
 * @param {number | null | undefined} clipped share 0 … 1
 * @returns {{ on: boolean, quiet: number }}
 */
export function overloadVerdict(prev, clipped) {
  if (typeof clipped !== 'number' || !Number.isFinite(clipped)) return OFF;
  const was = prev ?? OFF;
  if (!was.on) return clipped >= OVERLOAD_ON ? { on: true, quiet: 0 } : OFF;
  if (clipped >= OVERLOAD_OFF) return { on: true, quiet: 0 };
  const quiet = was.quiet + 1;
  return quiet >= OVERLOAD_CLEAR_POLLS ? OFF : { on: true, quiet };
}
