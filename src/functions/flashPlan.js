// Turns a parsed firmware archive (parseFirmwareArchive's FirmwareArchive,
// see firmwareArchive.js) into the address/data pairs esptool-js's
// writeFlash expects, and classifies a bare .bin the user drops in so its
// flash address is read from the image itself rather than assumed.
//
// Relative imports with an explicit `.js` extension, no `esptool-js`
// import: this file is reached from the plain-Node suite
// (scripts/test-firmware.mjs) — see src/devices/registry.js's header
// comment for the same rule elsewhere. Every esptool-js detail lives only
// in src/services/FlasherService.js, which this file must stay reachable
// without.

/** @typedef {'three-file'|'merged'} FlashMode */

// Flash offsets for the ATS Mini's ESP32-S3 partition layout. 'merged'
// spans the whole flash starting at 0x0, so it is never combined with the
// other three in one plan — see buildFlashPlan's header comment.
export const FLASH_ADDRESSES = Object.freeze({
  bootloader: 0x0,
  partitions: 0x8000,
  // otadata: boot_app0.bin resets it so the bootloader starts app0, where
  // the app is written. The table has two app slots (app0 0x10000, app1
  // 0x310000); a radio updated over Wi-Fi boots app1, and without this reset
  // keeps booting the old firmware after a USB install.
  bootApp0: 0xe000,
  app: 0x10000,
  merged: 0x0,
});

/**
 * Builds the ordered list of address/data pairs esptool-js's writeFlash
 * consumes.
 *
 * 'three-file' writes the bootloader, partition table, the otadata reset
 * (boot_app0.bin, when the archive has it) and app image separately —
 * about 1.7 MB transferred, and the radio's own settings and memory slots
 * (the nvs, littlefs and settings partitions, outside those regions)
 * survive. 'merged' writes a single 8 MB image spanning the entire flash,
 * those partitions included (as 0xFF), which always erases them.
 *
 * There is no default mode: guessing between "preserves your settings"
 * and "wipes them" is not a recoverable mistake, so an unrecognised mode
 * (including `undefined`, i.e. an omitted argument) throws rather than
 * falling back to either.
 *
 * @param {import('./firmwareArchive.js').FirmwareArchive} archive
 * @param {FlashMode} mode
 * @returns {{ data: Uint8Array, address: number }[]}
 */
export function buildFlashPlan(archive, mode) {
  if (mode === 'three-file') {
    return [
      { data: archive.files.bootloader, address: FLASH_ADDRESSES.bootloader },
      { data: archive.files.partitions, address: FLASH_ADDRESSES.partitions },
      ...(archive.files.bootApp0 ? [{ data: archive.files.bootApp0, address: FLASH_ADDRESSES.bootApp0 }] : []),
      { data: archive.files.app, address: FLASH_ADDRESSES.app },
    ];
  }
  if (mode === 'merged') {
    return [{ data: archive.files.merged, address: FLASH_ADDRESSES.merged }];
  }
  throw new Error(`Unknown flash mode "${mode}"; expected 'three-file' or 'merged'.`);
}

// The ESP image format's own magic byte (esptool's `ESP_IMAGE_MAGIC`), at
// offset 0 of both a merged image and a standalone app/OTA image. Required
// before either esp_app_desc rule below: without it, a non-ESP file that
// happens to carry esp_app_desc's own 4-byte magic at 0x20 by coincidence
// would be misclassified as an app image and offered a 0x10000 write.
const ESP_IMAGE_MAGIC = 0xe9;

// esp_app_desc's own magic number (ESP-IDF's `ESP_APP_DESC_MAGIC_WORD`),
// stored little-endian in the image.
const APP_DESC_MAGIC = 0xabcd5432;

// Offset of esp_app_desc from the start of an app image: a 24-byte image
// header, then the first segment header (8 bytes), then the descriptor
// itself begins.
const APP_DESC_OFFSET = 24 + 8; // 0x20

/**
 * Reads the little-endian uint32 at `imageStart + APP_DESC_OFFSET`, or
 * `null` if that probe would run past the end of `bytes` — a file too
 * short to carry the descriptor there is never misread as carrying it.
 * @param {Uint8Array} bytes
 * @param {number} imageStart
 * @returns {number|null}
 */
function readAppDescMagicAt(bytes, imageStart) {
  const probeAt = imageStart + APP_DESC_OFFSET;
  if (probeAt < 0 || probeAt + 4 > bytes.length) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(probeAt, true);
}

/**
 * Classifies a bare `.bin` the user supplied directly (not from inside a
 * recognised archive), so its flash address is read from the image rather
 * than assumed. Both a merged image and a standalone app/OTA image start
 * with the same magic byte (0xE9), so the first byte cannot tell them
 * apart — but a merged image contains a full app image at 0x10000, and
 * that app image's own esp_app_desc magic is the discriminator.
 *
 * Ordered rules, first match wins:
 *   1. esp_app_desc magic at 0x10000 + 0x20 -> merged, write at 0x0.
 *   2. esp_app_desc magic at 0x20 -> a standalone app/OTA image, write at
 *      0x10000 (writing it at 0x0 would overwrite the bootloader).
 *   3. neither -> unknown; never written anywhere.
 *
 * Rule 1 precedes rule 2 deliberately: a merged image also carries a
 * matching descriptor at 0x20 (inside its own embedded app image), so
 * checking 0x20 first would call a merged image "app" — right for a
 * standalone app image only by accident.
 *
 * Requires the ESP image magic (0xE9) at offset 0 before checking either
 * esp_app_desc rule: that magic alone is only one byte, easy for an
 * unrelated file to share by chance, but a file that ALSO happens to carry
 * esp_app_desc's own 4-byte word at exactly 0x20 is a coincidence worth
 * refusing rather than trusting into a 0x10000 write.
 *
 * Accepts an ArrayBuffer or a Uint8Array view, exactly like
 * parseFirmwareArchive does (see firmwareArchive.js) — this is what
 * `File.arrayBuffer()` hands back.
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {{ kind: 'merged'|'app'|'unknown', address: number|null }}
 */
export function classifyRawImage(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.length < 1 || bytes[0] !== ESP_IMAGE_MAGIC) {
    return { kind: 'unknown', address: null };
  }
  if (readAppDescMagicAt(bytes, FLASH_ADDRESSES.app) === APP_DESC_MAGIC) {
    return { kind: 'merged', address: FLASH_ADDRESSES.merged };
  }
  if (readAppDescMagicAt(bytes, 0) === APP_DESC_MAGIC) {
    return { kind: 'app', address: FLASH_ADDRESSES.app };
  }
  return { kind: 'unknown', address: null };
}
