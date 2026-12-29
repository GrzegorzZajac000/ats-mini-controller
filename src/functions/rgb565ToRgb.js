/**
 * Converts RGB565 hex value to RGB object
 * @param {string} rgb565 - 4-character hex string (e.g., "F800")
 * @returns {Object} RGB object with r, g, b values (0-255)
 */
const rgb565ToRgb = rgb565 => {
  const value = parseInt(rgb565, 16);
  const r = ((value >> 11) & 0x1F) * 255 / 31;
  const g = ((value >> 5) & 0x3F) * 255 / 63;
  const b = (value & 0x1F) * 255 / 31;

  return {
    r: Math.round(r),
    g: Math.round(g),
    b: Math.round(b)
  };
};

export default rgb565ToRgb;
