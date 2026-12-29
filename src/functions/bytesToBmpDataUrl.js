// BMP bytes -> data-URL conversion, shared by both screenshot transfer
// paths: hex text (official/Monster, decoded first by
// handleScreenshotData.js) and raw binary (Berndt, accumulated directly by
// WireDecoder.ingestBytes — see that file's own comments). No imports: this
// module is pure, and is reachable from a plain-Node test script
// (scripts/test-devices.mjs), which has no resolver for the `@/`
// alias — see src/devices/registry.js for the established
// convention of relative imports with an explicit `.js` extension. This
// file happens to need none at all.

// BITMAPFILEHEADER.bfSize: total file size, uint32 little-endian, at byte
// offset 2 (right after the 2-byte 'BM' magic).
const BMP_SIZE_OFFSET = 2;
const BMP_SIZE_BYTES = 4;

// Building the base64 string in chunks avoids feeding
// `String.fromCharCode` one argument at a time — Berndt's full 163254-byte
// capture would otherwise cost ~163k string concatenations on the main
// thread, enough to visibly stall it.
const CHUNK_SIZE = 8192;

/**
 * Reads the total file size declared in a BMP header (BITMAPFILEHEADER.bfSize,
 * bytes 2-5, little-endian). Returns `null` unless the buffer both starts
 * with the 'BM' magic AND carries at least 6 bytes — a header that has not
 * fully arrived yet must read as "not known yet", never as a guess.
 * @param {Uint8Array} bytes
 * @returns {number|null}
 */
export function readBmpFileSize(bytes) {
  if (!bytes || bytes.length < BMP_SIZE_OFFSET + BMP_SIZE_BYTES) return null;
  if (bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null; // 'B', 'M'
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return view.getUint32(BMP_SIZE_OFFSET, true);
}

/**
 * Converts raw BMP bytes into a `data:image/bmp;base64,...` URL.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function bytesToBmpDataUrl(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK_SIZE));
  }
  return `data:image/bmp;base64,${btoa(binary)}`;
}
