/**
 * Converts RGB values to RGB565 hex string
 * @param {number} r - Red value (0-255)
 * @param {number} g - Green value (0-255)
 * @param {number} b - Blue value (0-255)
 * @returns {string} 4-character hex string (e.g., "F800")
 */
const rgbToRgb565 = (r, g, b) => {
  const r5 = Math.round(r * 31 / 255) & 0x1F;
  const g6 = Math.round(g * 63 / 255) & 0x3F;
  const b5 = Math.round(b * 31 / 255) & 0x1F;
  const rgb565 = (r5 << 11) | (g6 << 5) | b5;

  return rgb565.toString(16).toUpperCase().padStart(4, '0');
};

export default rgbToRgb565;
