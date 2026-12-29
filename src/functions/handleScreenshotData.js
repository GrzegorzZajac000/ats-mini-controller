import eventBus from '@/class/EventBus';
import { t } from '@/i18n/t';
import { bytesToBmpDataUrl } from '@/functions/bytesToBmpDataUrl';

/**
 * Converts hex screenshot data to base64 BMP image
 * @param {string} screenshotData - Raw hex data from device
 * @returns {string} Base64 data URL for BMP image
 */
const handleScreenshotData = screenshotData => {
  let cleanHex = screenshotData.replace(/\s+/g, '').replace(/[^0-9a-fA-F]/g, '');

  if (cleanHex.length % 2 !== 0) {
    cleanHex = cleanHex.slice(0, -1);
  }

  // Earliest "BM" header in either case — preferring one casing regardless
  // of position could pick an accidental match deep in the pixel data and
  // truncate the image.
  const lower = cleanHex.indexOf('424d');
  const upper = cleanHex.indexOf('424D');
  const bmpStart = lower === -1 ? upper : upper === -1 ? lower : Math.min(lower, upper);

  if (bmpStart !== -1) {
    cleanHex = cleanHex.substring(bmpStart);
  }

  if (cleanHex.length < 108) {
    eventBus.emit('addLog', { message: t('screenshot.failedTooShort') });
    return '';
  }

  try {
    // Decode into a typed array, then hand off to the shared BMP encoder
    // (src/functions/bytesToBmpDataUrl.js) — also used, unmodified, by
    // Berndt's raw binary transfer (WireDecoder.ingestBytes).
    const bytes = new Uint8Array(cleanHex.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(cleanHex.substr(i * 2, 2), 16);
    }
    return bytesToBmpDataUrl(bytes);
  } catch (error) {
    eventBus.emit('addLog', { message: t('screenshot.processingError', { error: error.message }) });
    return '';
  }
};

export default handleScreenshotData;
