// Minimal ZIP container reader: central directory listing + per-entry
// decompression. No third-party ZIP library — inflate uses the native
// DecompressionStream('deflate-raw'), per this feature's constraints.
//
// Relative imports with an explicit `.js` extension: this file is reached
// from the plain-Node suite (scripts/test-firmware.mjs), which has no
// resolver for the `@/` alias or extensionless specifiers — see
// src/devices/registry.js's header comment for the same rule elsewhere.
//
// The load-bearing rule: entry sizes ALWAYS come from the central
// directory, never from the local file header. When general-purpose bit 3
// is set, the local header's size fields are zero (the real sizes follow
// the data in a data descriptor); reading only the central directory's
// sizes sidesteps data descriptors entirely and is correct regardless of
// bit 3.

const EOCD_SIGNATURE = 0x06054b50;
const EOCD_SIZE = 22;
const EOCD_MAX_COMMENT = 65535;
const EOCD_SCAN_WINDOW = EOCD_SIZE + EOCD_MAX_COMMENT;

const CENTRAL_SIGNATURE = 0x02014b50;
const CENTRAL_HEADER_SIZE = 46;

const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_HEADER_SIZE = 30;

const METHOD_STORED = 0;
const METHOD_DEFLATE = 8;

export class ZipFormatError extends Error {
  /** @param {string} message @param {string} code @param {{ cause?: unknown }} [options] */
  constructor(message, code, options) {
    super(message, options);
    this.name = 'ZipFormatError';
    this.code = code;
  }
}

/**
 * @typedef {{ name: string, method: number, compressedSize: number,
 *             uncompressedSize: number, dataOffset: number }} ZipEntry
 */

/**
 * Scans backwards from the end of the buffer for the End Of Central
 * Directory record. The trailing comment may be up to 65535 bytes, so the
 * signature can appear anywhere in the last EOCD_SCAN_WINDOW bytes.
 *
 * A signature match alone is not enough to trust: a crafted file can carry
 * a forged EOCD + central directory (real data offsets, renamed entries)
 * appended after the real EOCD, patching the real EOCD's own comment-length
 * field so the forged tail reads as "just the real EOCD's comment". Each
 * candidate is checked for self-consistency — its own comment-length field
 * must exactly account for every byte between it and the true end of the
 * buffer — but this does NOT resolve the attack on its own: when the forged
 * tail is itself a complete, freestanding EOCD ending exactly at the true
 * end of the file, it is *equally* self-consistent, and nothing in the ZIP
 * format distinguishes "the real EOCD's comment happens to look like a
 * second EOCD" from "the file genuinely, unambiguously ends with a second,
 * later EOCD". This is a real, verified failure mode, not a hypothetical
 * one: reproduced independently against Info-ZIP `unzip` 6.00 and Python's
 * `zipfile`, both of which resolve such a file to the forged entry (i.e.
 * the same ambiguity affects them, not just a naive implementation of this
 * function) — so no downstream "reference" tool can be trusted to
 * disambiguate this either. The only safe behaviour when the scan window
 * contains more than one self-consistent candidate is to refuse the file
 * outright rather than silently pick one.
 * @param {Uint8Array} bytes
 * @returns {number} byte offset of the EOCD signature
 */
function findEocdOffset(bytes) {
  if (bytes.length < EOCD_SIZE) {
    throw new ZipFormatError('File too small to contain a ZIP end-of-central-directory record.', 'NOT_A_ZIP');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = Math.max(0, bytes.length - EOCD_SCAN_WINDOW);
  const candidates = [];
  for (let offset = bytes.length - EOCD_SIZE; offset >= start; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE
      && view.getUint16(offset + 20, true) === bytes.length - offset - EOCD_SIZE) {
      candidates.push(offset);
    }
  }
  if (candidates.length === 0) {
    throw new ZipFormatError('No ZIP end-of-central-directory signature found.', 'NOT_A_ZIP');
  }
  if (candidates.length > 1) {
    throw new ZipFormatError('Multiple self-consistent end-of-central-directory records found; refusing to guess which is authoritative.', 'NOT_A_ZIP');
  }
  return candidates[0];
}

/**
 * Bounds-checked read helper: throws before any out-of-range slice/read.
 * @param {Uint8Array} bytes
 * @param {number} offset
 * @param {number} length
 * @param {string} code
 */
function assertRange(bytes, offset, length, code) {
  if (!Number.isFinite(offset) || !Number.isFinite(length) || offset < 0 || length < 0
    || offset + length > bytes.length) {
    throw new ZipFormatError(`ZIP record runs past the end of the buffer (offset=${offset}, length=${length}).`, code);
  }
}

/**
 * Parses the ZIP central directory and returns one ZipEntry per member.
 * Every offset/length is bounds-checked against bytes.length before it is
 * used to slice or index — a malformed or truncated file throws
 * ZipFormatError rather than allocating from an attacker-controlled size.
 * @param {Uint8Array} bytes
 * @returns {ZipEntry[]}
 */
export function readCentralDirectory(bytes) {
  const eocdOffset = findEocdOffset(bytes);
  assertRange(bytes, eocdOffset, EOCD_SIZE, 'NOT_A_ZIP');
  const eocd = new DataView(bytes.buffer, bytes.byteOffset + eocdOffset, EOCD_SIZE);

  const totalEntries = eocd.getUint16(10, true);
  const centralDirOffset = eocd.getUint32(16, true);
  const centralDirSize = eocdOffset - centralDirOffset;

  assertRange(bytes, centralDirOffset, 0, 'TRUNCATED');
  if (centralDirOffset > eocdOffset || centralDirSize < 0) {
    throw new ZipFormatError('Central directory offset is inconsistent with the end-of-central-directory record.', 'TRUNCATED');
  }
  assertRange(bytes, centralDirOffset, centralDirSize, 'TRUNCATED');

  const entries = [];
  let offset = centralDirOffset;

  for (let i = 0; i < totalEntries; i += 1) {
    assertRange(bytes, offset, CENTRAL_HEADER_SIZE, 'TRUNCATED');
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, CENTRAL_HEADER_SIZE);
    const signature = view.getUint32(0, true);
    if (signature !== CENTRAL_SIGNATURE) {
      throw new ZipFormatError(`Expected central directory file header signature at offset ${offset}.`, 'TRUNCATED');
    }

    const method = view.getUint16(10, true);
    const compressedSize = view.getUint32(20, true);
    const uncompressedSize = view.getUint32(24, true);
    const nameLen = view.getUint16(28, true);
    const extraLen = view.getUint16(30, true);
    const commentLen = view.getUint16(32, true);
    const localHeaderOffset = view.getUint32(42, true);

    const nameStart = offset + CENTRAL_HEADER_SIZE;
    assertRange(bytes, nameStart, nameLen, 'TRUNCATED');
    const name = new TextDecoder('utf-8').decode(bytes.subarray(nameStart, nameStart + nameLen));

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize,
      dataOffset: dataOffsetFor(bytes, localHeaderOffset),
    });

    offset = nameStart + nameLen + extraLen + commentLen;
  }

  return entries;
}

/**
 * Resolves a local file header's offset into the start of its entry data,
 * bounds-checking every field along the way. Only the name/extra lengths
 * are read from the local header — sizes always come from the central
 * directory (see module header comment).
 * @param {Uint8Array} bytes
 * @param {number} localHeaderOffset
 * @returns {number}
 */
function dataOffsetFor(bytes, localHeaderOffset) {
  assertRange(bytes, localHeaderOffset, LOCAL_HEADER_SIZE, 'TRUNCATED');
  const view = new DataView(bytes.buffer, bytes.byteOffset + localHeaderOffset, LOCAL_HEADER_SIZE);
  const signature = view.getUint32(0, true);
  if (signature !== LOCAL_SIGNATURE) {
    throw new ZipFormatError(`Expected local file header signature at offset ${localHeaderOffset}.`, 'TRUNCATED');
  }
  const nameLen = view.getUint16(26, true);
  const extraLen = view.getUint16(28, true);
  return localHeaderOffset + LOCAL_HEADER_SIZE + nameLen + extraLen;
}

/**
 * Reads and decompresses one entry's data. Sizes are taken exclusively
 * from the ZipEntry produced by readCentralDirectory (i.e. the central
 * directory), never re-read from the local header.
 * @param {Uint8Array} bytes
 * @param {ZipEntry} entry
 * @returns {Promise<Uint8Array>}
 */
export async function readEntryData(bytes, entry) {
  assertRange(bytes, entry.dataOffset, entry.compressedSize, 'TRUNCATED');
  const compressed = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);

  if (entry.method === METHOD_STORED) {
    return compressed.slice();
  }
  if (entry.method === METHOD_DEFLATE) {
    const out = await inflateRaw(compressed);
    // Post-hoc comparison against an already-produced buffer, not a
    // pre-allocation from the declared size (see the module-level rule
    // above): a clean deflate stream can still legitimately decode to
    // fewer or more bytes than the central directory claims, which would
    // otherwise ship a truncated/wrong-length image to the device silently.
    if (out.length !== entry.uncompressedSize) {
      throw new ZipFormatError(`Entry "${entry.name}" decompressed to ${out.length} bytes; the central directory declares ${entry.uncompressedSize}.`, 'TRUNCATED');
    }
    return out;
  }
  throw new ZipFormatError(`Unsupported compression method: ${entry.method}.`, 'UNSUPPORTED_COMPRESSION');
}

/**
 * @param {Uint8Array} compressed
 * @returns {Promise<Uint8Array>}
 */
async function inflateRaw(compressed) {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  try {
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  } catch (cause) {
    // DecompressionStream rejects with a bare TypeError (no `.code`) on a
    // corrupt or truncated deflate body, which is neither a ZipFormatError
    // nor one of the seven codes the UI switches on. Re-throw as the
    // contract this function already declares (@throws {ZipFormatError}).
    throw new ZipFormatError('Entry data is not a valid deflate stream.', 'TRUNCATED', { cause });
  }
}
