/**
 * Converts hex color string to RGB object
 * @param {string} hex - Hex color string (e.g., "#FF0000" or "FF0000")
 * @returns {Object} RGB object with r, g, b values (0-255)
 */
const hexToRgb = hex => {
  const cleaned = hex.replace('#', '');
  const r = parseInt(cleaned.substring(0, 2), 16);
  const g = parseInt(cleaned.substring(2, 4), 16);
  const b = parseInt(cleaned.substring(4, 6), 16);

  return { r, g, b };
};

export default hexToRgb;
