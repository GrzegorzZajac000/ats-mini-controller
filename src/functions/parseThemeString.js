/**
 * Parses a theme string into an array of RGB565 color values
 * Format: "x0000xFFFFxD69AxF800..."
 * @param {string} themeString - Theme string from device
 * @returns {Array<string>} Array of hex color values (without 'x' prefix)
 */
const parseThemeString = themeString => {
  if (!themeString) {
    return [];
  }

  const matches = themeString.match(/x([0-9a-fA-F]{4})/g);

  if (!matches) {
    return [];
  }

  return matches.map(match => match.substring(1));
};

export default parseThemeString;
