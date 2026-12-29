// App code (not a port).
//
// How an aeronautical channel is tuned, shared by the Stations tab's
// Aviation body and the band plan list's airport frequencies: AM; 6 kHz wide
// with an 8.33 kHz step on an 8.33 kHz channel, 8 kHz wide with a 25 kHz
// step on a 25 kHz one; a literal frequency (spacing null: an off-raster
// CTAF, a "132.020") is tuned as it is, 8 kHz wide, the step left alone.
// Pure, no imports (plain Node reads it too).

/**
 * @param {{ hz: number, spacing: 8.33 | 25 | null }} freq
 * @returns {{ freqHz: number, mode: 'am', bandwidth: number, stepHz: number | null }}
 */
export function airTuning(freq) {
  const narrow = freq.spacing === 8.33;
  return {
    freqHz: freq.hz,
    mode: 'am',
    bandwidth: narrow ? 6000 : 8000,
    stepHz: narrow ? 8330 : freq.spacing === 25 ? 25000 : null,
  };
}
