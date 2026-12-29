// SSTV mode definitions (timings per JL Barber N7CXI, "Proposal for SSTV
// Mode Specifications", Dayton 2000). Shared by the decoder and the
// test-signal encoder, so a round-trip exercises one consistent table.
//
// Line segment model: each line is a fixed sequence of segments; 'tone'
// segments carry a constant frequency, 'scan' segments carry `width`
// pixels of one RGB channel (frequency 1500 Hz = 0 … 2300 Hz = 255).

export const SSTV_BLACK_FREQ = 1500;
export const SSTV_WHITE_FREQ = 2300;
export const SSTV_SYNC_FREQ = 1200;

// channel: 0 = R, 1 = G, 2 = B
const martin = scanMs => ({
  family: 'martin',
  width: 320,
  height: 256,
  preambleMs: 0,
  segments: [
    { type: 'tone', freq: 1200, ms: 4.862 }, // sync
    { type: 'tone', freq: 1500, ms: 0.572 }, // sync porch
    { type: 'scan', channel: 1, ms: scanMs }, // G
    { type: 'tone', freq: 1500, ms: 0.572 },
    { type: 'scan', channel: 2, ms: scanMs }, // B
    { type: 'tone', freq: 1500, ms: 0.572 },
    { type: 'scan', channel: 0, ms: scanMs }, // R
    { type: 'tone', freq: 1500, ms: 0.572 },
  ],
  // Sync realignment: the 1200 Hz sync sits at the start of each line
  syncAt: { offsetMs: 0, ms: 4.862 },
});

const scottie = scanMs => ({
  family: 'scottie',
  width: 320,
  height: 256,
  preambleMs: 9, // "starting" sync before the first line only
  segments: [
    { type: 'tone', freq: 1500, ms: 1.5 },
    { type: 'scan', channel: 1, ms: scanMs }, // G
    { type: 'tone', freq: 1500, ms: 1.5 },
    { type: 'scan', channel: 2, ms: scanMs }, // B
    { type: 'tone', freq: 1200, ms: 9 }, // sync
    { type: 'tone', freq: 1500, ms: 1.5 }, // sync porch
    { type: 'scan', channel: 0, ms: scanMs }, // R
  ],
  syncAt: { offsetMs: 3 + 2 * scanMs, ms: 9 },
});

export const SSTV_MODES = {
  44: { key: 'MARTIN_M1', name: 'Martin M1', ...martin(146.432) },
  40: { key: 'MARTIN_M2', name: 'Martin M2', ...martin(73.216) },
  60: { key: 'SCOTTIE_S1', name: 'Scottie S1', ...scottie(138.24) },
  56: { key: 'SCOTTIE_S2', name: 'Scottie S2', ...scottie(88.064) },
};

/** Map mode key ('MARTIN_M1', …) -> VIS code. */
export const SSTV_VIS_BY_KEY = Object.fromEntries(
  Object.entries(SSTV_MODES).map(([vis, mode]) => [mode.key, Number(vis)])
);

/** @param {object} mode Mode definition @returns {number} Line duration in ms */
export function lineDurationMs(mode) {
  return mode.segments.reduce((sum, seg) => sum + seg.ms, 0);
}

/**
 * Frequency (Hz) -> pixel value (0-255).
 * @param {number} freq Instantaneous frequency in Hz
 * @returns {number} Clamped 8-bit luminance value
 */
export function freqToLevel(freq) {
  const v = ((freq - SSTV_BLACK_FREQ) / (SSTV_WHITE_FREQ - SSTV_BLACK_FREQ)) * 255;
  return Math.max(0, Math.min(255, Math.round(v)));
}

/**
 * Pixel value (0-255) -> frequency (Hz).
 * @param {number} level 8-bit luminance value
 * @returns {number} Frequency in Hz
 */
export function levelToFreq(level) {
  return SSTV_BLACK_FREQ + (level / 255) * (SSTV_WHITE_FREQ - SSTV_BLACK_FREQ);
}
