// Waterfall colour maps: the swatch stops (tuning.js) interpolated
// into 256-entry RGB lookup tables for the canvas, plus the CSS gradient
// for the radio tiles. App code (not a port); the stops themselves are the
// app's own maps.

import { COLOUR_MAP_DEFAULT, COLOUR_MAP_STOPS } from '../tuning.js';

export const LUT_SIZE = 256;

function hexToRgb(hex) {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

/**
 * Interpolated LUT for a map id (unknown ids fall back to the default, so
 * a corrupt profile still paints). Returns 256 × [r, g, b], sRGB 0..255.
 */
export function lutFor(mapId) {
  const stops = COLOUR_MAP_STOPS[mapId] ?? COLOUR_MAP_STOPS[COLOUR_MAP_DEFAULT];
  const lut = new Array(LUT_SIZE);
  let seg = 0;
  for (let i = 0; i < LUT_SIZE; i++) {
    const pos = i / (LUT_SIZE - 1);
    while (seg < stops.length - 2 && pos > stops[seg + 1][0]) seg += 1;
    const [p0, c0] = stops[seg];
    const [p1, c1] = stops[seg + 1];
    const mix = p1 > p0 ? Math.min(1, Math.max(0, (pos - p0) / (p1 - p0))) : 0;
    const [r0, g0, b0] = hexToRgb(c0);
    const [r1, g1, b1] = hexToRgb(c1);
    lut[i] = [
      Math.round(r0 + (r1 - r0) * mix),
      Math.round(g0 + (g1 - g0) * mix),
      Math.round(b0 + (b1 - b0) * mix),
    ];
  }
  return lut;
}

/** The same stops as a CSS gradient (the radio tiles reuse the LUT data). */
export function cssGradientFor(mapId) {
  const stops = COLOUR_MAP_STOPS[mapId] ?? COLOUR_MAP_STOPS[COLOUR_MAP_DEFAULT];
  return `linear-gradient(90deg, ${stops.map(([pos, hex]) => `${hex} ${(pos * 100).toFixed(0)}%`).join(', ')})`;
}
