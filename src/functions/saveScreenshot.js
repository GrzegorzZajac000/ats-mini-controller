/**
 * Saves screenshot to disk
 * @param {string} screenshotDataUrl - Base64 data URL of screenshot
 * @param {string} filename - Optional filename
 */
const saveScreenshot = (screenshotDataUrl, filename = null) => {
  if (!screenshotDataUrl) {
    return;
  }

  const link = document.createElement('a');
  link.href = screenshotDataUrl;
  link.download = filename || `ats-screenshot-${Date.now()}.bmp`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

export default saveScreenshot;
