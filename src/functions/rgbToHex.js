/**
 * Converts RGB values to hex color string for HTML color input
 * @param {number} r - Red value (0-255)
 * @param {number} g - Green value (0-255)
 * @param {number} b - Blue value (0-255)
 * @returns {string} Hex color string (e.g., "#FF0000")
 */
const rgbToHex = (r, g, b) => {
  const toHex = value => {
    const hex = Math.round(value).toString(16);

    return hex.length === 1 ? '0' + hex : hex;
  };

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
};

export default rgbToHex;
