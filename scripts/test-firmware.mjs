// Plain-Node assertions for the ZIP reader and firmware-archive parser.
// Run: node scripts/test-firmware.mjs
// No test framework in this repo by design.
//
// Fixtures are built in-process with node:zlib so no binary blobs enter the
// repo. Later tasks append more assertion blocks to this same file BEFORE
// the final console.log — that line must remain the last statement.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import {
  readCentralDirectory, readEntryData, ZipFormatError,
} from '../src/functions/zipReader.js';
import {
  parseFirmwareArchive, FirmwareArchiveError, ARCHIVE_ROOT_RE,
} from '../src/functions/firmwareArchive.js';
import {
  detectVariantFromEfuse, compareVariant, PSRAM_CAP_TO_VARIANT,
} from '../src/functions/firmwareVariant.js';
import {
  normalizeReleases, RELEASES_LIMIT, parseReleaseVersion, newestRelease,
} from '../src/functions/githubReleases.js';
import { buildFlashPlan, FLASH_ADDRESSES, classifyRawImage } from '../src/functions/flashPlan.js';
import { shouldBlockNavigation } from '../src/functions/firmwareWriteLock.js';

/**
 * Builds a minimal but real ZIP. `entries` is [{ name, data, store }].
 * A name ending in '/' is written as a directory: stored, zero-length.
 * `flagBit3` sets the data-descriptor flag AND zeroes the LOCAL header's
 * size fields, exactly as a streaming zipper does — the case that catches
 * a reader taking sizes from the wrong header.
 */
function buildZip(entries, { flagBit3 = false } = {}) {
  const enc = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const isDir = entry.name.endsWith('/');
    // `?? new Uint8Array(0)`: an entry may legitimately carry no data even
    // when its name has no trailing slash. Without this, deflateRawSync
    // throws ERR_INVALID_ARG_TYPE before the parser under test is reached,
    // and the failure looks like a parser bug.
    const raw = isDir ? new Uint8Array(0) : (entry.data ?? new Uint8Array(0));
    const stored = isDir || entry.store === true;
    const body = stored ? raw : new Uint8Array(deflateRawSync(raw));
    const method = stored ? 0 : 8;
    const flag = flagBit3 && !isDir ? 0x08 : 0x00;

    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flag, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, 0, true);
    lv.setUint32(18, flag ? 0 : body.length, true);
    lv.setUint32(22, flag ? 0 : raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flag, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, 0, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);

    locals.push(lh, body);
    centrals.push(cd);
    offset += lh.length + body.length;
  }

  const cdBytes = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdBytes, true);
  ev.setUint32(16, offset, true);

  const parts = [...locals, ...centrals, eocd];
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const bin = (byte, len) => new Uint8Array(len).fill(byte);

function atsArchive(root = 'ats-mini-v2.38-ospi/', opts = {}) {
  return buildZip([
    { name: root },
    { name: `${root}ats-mini.ino.merged.bin`, data: bin(0xff, 512) },
    { name: `${root}ats-mini.ino.partitions.bin`, data: bin(0xaa, 3072) },
    { name: `${root}ats-mini.ino.bootloader.bin`, data: bin(0xbb, 19968) },
    { name: `${root}ats-mini.ino.bin`, data: bin(0xcc, 4096) },
    { name: `${root}CHANGELOG.md`, data: new TextEncoder().encode('# 2.38\n') },
  ], opts);
}

async function code(fn) {
  try { await fn(); } catch (err) { return err.code; }
  return null;
}

/**
 * Raw BYTE search (never through TextDecoder/TextEncoder — a central
 * directory record is binary, not valid UTF-8, and decoding it can shift
 * character indices away from real byte offsets on any byte >= 0x80, e.g.
 * inside a `localHeaderOffset` field). Returns every start index where
 * `needle` occurs in `haystack`.
 */
function findAllByteMatches(haystack, needle) {
  const matchesAt = (i) => needle.every((b, j) => haystack[i + j] === b);
  const positions = [];
  for (let i = 0; i <= haystack.length - needle.length; i += 1) {
    if (matchesAt(i)) positions.push(i);
  }
  return positions;
}

// ---- zipReader ----------------------------------------------------------

{
  const zip = atsArchive();
  const entries = readCentralDirectory(zip);
  const names = entries.map((e) => e.name);
  assert.ok(names.includes('ats-mini-v2.38-ospi/ats-mini.ino.bin'),
    'central directory lists every member');
  // Property, not a predicted index: whatever order entries come back in,
  // each one's data round-trips to the bytes that went in.
  const app = entries.find((e) => e.name.endsWith('ats-mini.ino.bin'));
  assert.deepEqual(await readEntryData(zip, app), bin(0xcc, 4096),
    'deflated member round-trips');
  const dir = entries.find((e) => e.name.endsWith('/'));
  assert.equal((await readEntryData(zip, dir)).length, 0,
    'stored zero-length directory entry round-trips');
}

{
  // The data-descriptor trap: local sizes are zero, central ones are right.
  // A reader that trusts the local header returns empty data here.
  const zip = atsArchive('ats-mini-v2.38-ospi/', { flagBit3: true });
  const entries = readCentralDirectory(zip);
  const app = entries.find((e) => e.name.endsWith('ats-mini.ino.bin'));
  assert.deepEqual(await readEntryData(zip, app), bin(0xcc, 4096),
    'sizes come from the central directory, not the local header');
}

{
  // The error type is part of the contract, not just its code — the UI
  // distinguishes a malformed container from a wrong-project archive.
  await assert.rejects(
    async () => readCentralDirectory(bin(0x00, 64)),
    (err) => err instanceof ZipFormatError,
    'container failures are ZipFormatError');
  await assert.rejects(
    () => parseFirmwareArchive(atsArchive('some-other-project-v1.0/')),
    (err) => err instanceof FirmwareArchiveError,
    'archive-shape failures are FirmwareArchiveError');

  assert.equal(await code(async () => readCentralDirectory(bin(0x00, 64))),
    'NOT_A_ZIP', 'no EOCD signature');
  const zip = atsArchive();
  assert.equal(await code(async () => readCentralDirectory(zip.slice(0, zip.length - 8))),
    'NOT_A_ZIP', 'EOCD cut off');
  // Truncation past the central directory must be caught by a bounds check,
  // not by allocating from a size field that outruns the buffer.
  const entries = readCentralDirectory(zip);
  const app = entries.find((e) => e.name.endsWith('ats-mini.ino.bin'));
  assert.equal(await code(() => readEntryData(zip.slice(0, app.dataOffset + 4), app)),
    'TRUNCATED', 'entry data runs past the end of the buffer');
}

{
  const zip = buildZip([
    { name: 'x/' },
    { name: 'x/a.bin', data: bin(1, 8), store: true },
  ]);
  const entries = readCentralDirectory(zip);
  const e = entries.find((x) => x.name.endsWith('a.bin'));
  e.method = 99;
  assert.equal(await code(() => readEntryData(zip, e)),
    'UNSUPPORTED_COMPRESSION', 'only stored and deflate are accepted');
}

{
  // The attack: append a forged central directory (entry
  // names 'ospi' -> 'qspi', local-header offsets left pointing at the REAL
  // data) plus a second EOCD after the real one, and patch the real EOCD's
  // own comment-length field so the forged tail reads as "just the real
  // EOCD's comment". A reader that trusts whichever self-consistent EOCD
  // it finds first reports the forged names while returning the real
  // bytes — variant misidentification.
  //
  // Verified independently (outside this suite, via `unzip -l` and
  // Python's `zipfile` against the identical bytes) that BOTH resolve this
  // exact file to the forged 'qspi' entries — the ambiguity is real and
  // not specific to a naive implementation of this reader. There is no
  // "the real one" recoverable from this file by inspection; the only
  // safe outcome is refusal.
  const real = atsArchive('ats-mini-v2.38-ospi/');
  const realEocdOffset = real.length - 22;
  const realView = new DataView(real.buffer, real.byteOffset, real.byteLength);
  const centralDirOffset = realView.getUint32(realEocdOffset + 16, true);
  const realCentral = real.slice(centralDirOffset, realEocdOffset);

  // Raw-byte rename (see findAllByteMatches doc) — same length, so no
  // other central-directory field needs recomputing.
  const forgedCentral = new Uint8Array(realCentral);
  const needle = new TextEncoder().encode('ospi');
  const replacement = new TextEncoder().encode('qspi');
  for (const pos of findAllByteMatches(forgedCentral, needle)) {
    forgedCentral.set(replacement, pos);
  }

  const forgedCdOffset = real.length;
  const eocd2 = new Uint8Array(22);
  const eocd2View = new DataView(eocd2.buffer);
  eocd2View.setUint32(0, 0x06054b50, true);
  eocd2View.setUint16(8, 6, true);
  eocd2View.setUint16(10, 6, true);
  eocd2View.setUint32(12, forgedCentral.length, true);
  eocd2View.setUint32(16, forgedCdOffset, true);
  eocd2View.setUint16(20, 0, true);

  const attack = new Uint8Array(real.length + forgedCentral.length + eocd2.length);
  attack.set(real, 0);
  attack.set(forgedCentral, real.length);
  attack.set(eocd2, real.length + forgedCentral.length);

  // Patch the REAL EOCD's comment-length field to claim ownership of the
  // forged tail.
  const patchView = new DataView(attack.buffer, attack.byteOffset, attack.byteLength);
  patchView.setUint16(realEocdOffset + 20, forgedCentral.length + eocd2.length, true);

  let resolvedNames = null;
  let thrownCode = null;
  try {
    resolvedNames = readCentralDirectory(attack).map((e) => e.name);
  } catch (err) {
    thrownCode = err.code;
  }
  assert.ok(
    thrownCode === 'NOT_A_ZIP'
      || (resolvedNames !== null && resolvedNames.every((n) => n.includes('ospi'))),
    'a forged trailing EOCD is refused, or resolves to the real (ospi) entries — never qspi',
  );
}

{
  // A corrupt or truncated deflate stream is the most likely real-world
  // bad input (a partial download, bit rot). DecompressionStream rejects
  // with a bare TypeError carrying no `.code` the UI can switch on; this
  // must surface as ZipFormatError('TRUNCATED', ...) instead, matching
  // readEntryData's own documented @throws. The ZipEntry object returned
  // by readCentralDirectory is a plain JS object (mutated directly
  // elsewhere in this file, e.g. the UNSUPPORTED_COMPRESSION case above);
  // overwriting the underlying bytes in place plus adjusting the entry's
  // own `compressedSize` is simpler and less error-prone than re-deriving
  // and patching the on-disk central directory fields by hand.
  const good = bin(0xcc, 4096);
  const compressed = new Uint8Array(deflateRawSync(good));

  const truncatedZip = buildZip([{ name: 'trunc.bin', data: good }]);
  const truncatedEntry = readCentralDirectory(truncatedZip)[0];
  const truncated = compressed.slice(0, compressed.length - 3);
  truncatedZip.set(truncated, truncatedEntry.dataOffset);
  truncatedEntry.compressedSize = truncated.length;
  assert.equal(await code(() => readEntryData(truncatedZip, truncatedEntry)),
    'TRUNCATED', 'a deflate stream truncated mid-stream is refused, not thrown as a bare TypeError');

  const corruptedZip = buildZip([{ name: 'corrupt.bin', data: good }]);
  const corruptedEntry = readCentralDirectory(corruptedZip)[0];
  const corrupted = compressed.slice();
  corrupted[Math.floor(corrupted.length / 2)] ^= 0xff;
  corruptedZip.set(corrupted, corruptedEntry.dataOffset);
  assert.equal(await code(() => readEntryData(corruptedZip, corruptedEntry)),
    'TRUNCATED', 'a bit-corrupted deflate stream is refused, not thrown as a bare TypeError');
}

{
  // A clean, fully-valid deflate stream can still legitimately decode to
  // a different length than the central directory declares. Silently
  // returning the wrong-length buffer would ship a truncated image to the
  // device with no error at all — the cheapest possible guard, since this
  // is the one place in the module already holding both numbers.
  const zip = buildZip([{ name: 'short.bin', data: bin(0x11, 8) }]);
  const entries = readCentralDirectory(zip);
  const entry = entries[0];
  entry.uncompressedSize = 4096; // central directory "declares" 4096, not 8
  assert.equal(await code(() => readEntryData(zip, entry)),
    'TRUNCATED', 'decompressed length is checked against the declared uncompressedSize');
}

// ---- firmwareArchive ----------------------------------------------------

{
  const parsed = await parseFirmwareArchive(atsArchive());
  assert.equal(parsed.version, '2.38');
  assert.equal(parsed.variant, 'ospi');
  assert.equal(parsed.files.partitions.length, 3072);
  assert.equal(parsed.files.bootloader.length, 19968);
  assert.equal(parsed.changelog, '# 2.38\n');
}

{
  const parsed = await parseFirmwareArchive(atsArchive('ats-mini-v2.38-lilygo-t-embed/'));
  assert.equal(parsed.variant, 'lilygo-t-embed', 'the hyphenated variant parses whole');
  assert.equal(parsed.version, '2.38');
}

{
  // A build published between tags carries a `git describe` version
  // (e.g. `2.38-3-g6b81d91`), which itself contains hyphens — the case a
  // naive split on '-' gets wrong. Confirmed against a real release
  // (esp32-si4732/ats-mini tag v2.38-3-g6b81d91, published 2026-09-11):
  // its archive root is exactly this shape.
  const parsed = await parseFirmwareArchive(atsArchive('ats-mini-v2.38-3-g6b81d91-ospi/'));
  assert.equal(parsed.variant, 'ospi');
  assert.equal(parsed.version, '2.38-3-g6b81d91', 'a git-describe version is captured whole, hyphens and all');
}

{
  const parsed = await parseFirmwareArchive(atsArchive('ats-mini-v2.38-3-g6b81d91-lilygo-t-embed/'));
  assert.equal(parsed.variant, 'lilygo-t-embed', 'the hyphenated variant still parses whole alongside a git-describe version');
  assert.equal(parsed.version, '2.38-3-g6b81d91', 'a git-describe version is captured whole, hyphens and all');
}

{
  const parsed = await parseFirmwareArchive(atsArchive('ats-mini-v2.40-qspi/'));
  assert.equal(parsed.variant, 'qspi');
  assert.equal(parsed.version, '2.40', 'version is read, not hardcoded to 2.38');
}

{
  // An ArrayBuffer must be accepted as readily as a Uint8Array: the page
  // hands over whatever File.arrayBuffer() returns.
  const u8 = atsArchive();
  const ab = u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
  assert.equal((await parseFirmwareArchive(ab)).variant, 'ospi');
}

{
  assert.equal(await code(() => parseFirmwareArchive(atsArchive('some-other-project-v1.0/'))),
    'UNRECOGNISED_ROOT', 'a foreign archive is refused, never guessed at');
  assert.equal(await code(() => parseFirmwareArchive(buildZip([
    { name: 'a.bin', data: bin(1, 8) },
  ]))), 'NO_ROOT_DIR', 'flat archive with no root directory');
  assert.equal(await code(() => parseFirmwareArchive(buildZip([
    { name: 'ats-mini-v2.38-ospi/' },
    { name: 'ats-mini-v2.38-qspi/' },
  ]))), 'MULTIPLE_ROOTS', 'two roots is ambiguous, so it is refused');
  assert.equal(await code(() => parseFirmwareArchive(buildZip([
    { name: 'ats-mini-v2.38-ospi/' },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.merged.bin', data: bin(0xff, 16) },
  ]))), 'MISSING_FILE', 'the three-file members are required, not optional');
  // A valid archive plus one stray top-level file (e.g. a README) DOES
  // have a root directory, so NO_ROOT_DIR would be a false claim; the
  // top-level namespace is nonetheless not unambiguously one folder.
  assert.equal(await code(() => parseFirmwareArchive(buildZip([
    { name: 'ats-mini-v2.38-ospi/' },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.merged.bin', data: bin(0xff, 512) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.partitions.bin', data: bin(0xaa, 3072) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.bootloader.bin', data: bin(0xbb, 19968) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.bin', data: bin(0xcc, 4096) },
    { name: 'README.txt', data: bin(0x20, 4) },
  ]))), 'MULTIPLE_ROOTS', 'a stray top-level file is not misreported as NO_ROOT_DIR');
}

{
  // A ZIP central directory is a LIST, and nothing
  // in the format forbids two entries with the same name. The parser built
  // its lookup with a `Map.set` loop, which resolves that LAST-WINS in
  // silence: append a second `ats-mini.ino.bin` after the good one and every
  // ZIP tool still lists both, while the copy that gets FLASHED is the
  // appended one. "The file you inspected is not the file that gets
  // written", inside the module this installer treats as its safety
  // boundary.
  //
  // Ordered deliberately: the DUPLICATE is the second entry, so a last-wins
  // parser succeeds here and returns the wrong bytes rather than throwing —
  // i.e. without the fix these assertions fail by getting `null` back from
  // code(), not by getting some other error code.
  const dupApp = buildZip([
    { name: 'ats-mini-v2.38-ospi/' },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.merged.bin', data: bin(0xff, 512) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.partitions.bin', data: bin(0xaa, 3072) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.bootloader.bin', data: bin(0xbb, 19968) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.bin', data: bin(0xcc, 4096) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.bin', data: bin(0x42, 4096) },
    { name: 'ats-mini-v2.38-ospi/CHANGELOG.md', data: new TextEncoder().encode('# 2.38\n') },
  ]);
  assert.equal(await code(() => parseFirmwareArchive(dupApp)),
    'DUPLICATE_FILE',
    'a second copy of a required image is refused, not silently preferred over the first');

  // The changelog is not a flashable image, but a duplicate of it is still
  // an archive nobody can account for — and the same last-wins path decides
  // which one is rendered.
  const dupChangelog = buildZip([
    { name: 'ats-mini-v2.38-ospi/' },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.merged.bin', data: bin(0xff, 512) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.partitions.bin', data: bin(0xaa, 3072) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.bootloader.bin', data: bin(0xbb, 19968) },
    { name: 'ats-mini-v2.38-ospi/ats-mini.ino.bin', data: bin(0xcc, 4096) },
    { name: 'ats-mini-v2.38-ospi/CHANGELOG.md', data: new TextEncoder().encode('# real\n') },
    { name: 'ats-mini-v2.38-ospi/CHANGELOG.md', data: new TextEncoder().encode('# fake\n') },
  ]);
  assert.equal(await code(() => parseFirmwareArchive(dupChangelog)),
    'DUPLICATE_FILE', 'a duplicate non-required member is refused on the same terms');

  // And the ordinary archive is untouched by the check — a guard that also
  // refuses valid release assets would be worse than the bug.
  assert.equal((await parseFirmwareArchive(atsArchive())).variant, 'ospi',
    'the duplicate check does not reject a well-formed archive');
}

{
  // ARCHIVE_ROOT_RE is exported because the UI quotes it in an error
  // message. Pin the shape so the message and the parser cannot drift.
  assert.ok(ARCHIVE_ROOT_RE.test('ats-mini-v2.38-ospi/'));
  assert.ok(!ARCHIVE_ROOT_RE.test('ats-mini-v2.38-opsi/'), 'typo variant rejected');
  assert.ok(!ARCHIVE_ROOT_RE.test('prefix-ats-mini-v2.38-ospi/'), 'anchored at the start');
  assert.ok(ARCHIVE_ROOT_RE.test('ats-mini-v2.38-3-g6b81d91-ospi/'),
    'a git-describe version (hyphens and all) still parses as a root');
  // A root entry is a DIRECTORY entry, so the trailing slash is part of
  // the contract. Asserted against the pattern rather than through a built
  // archive: an archive with no trailing slash has no directory entry at
  // all, so it exercises NO_ROOT_DIR and proves nothing about this pattern.
  assert.ok(!ARCHIVE_ROOT_RE.test('ats-mini-v2.38-ospi'), 'the trailing slash is required');
}

// ---- firmwareVariant ------------------------------------------------------

{
  assert.equal(detectVariantFromEfuse({ psramCap: 1, psramVendor: 'AP_3v3' }).variant, 'ospi');
  assert.equal(detectVariantFromEfuse({ psramCap: 2, psramVendor: 'AP_1v8' }).variant, 'qspi');
  // cap 0 means no embedded PSRAM was reported. Guessing here is how a
  // radio gets bricked, so it must stay null.
  assert.equal(detectVariantFromEfuse({ psramCap: 0, psramVendor: '' }).variant, null);
  assert.equal(detectVariantFromEfuse({ psramCap: 3, psramVendor: '' }).variant, null);
  assert.equal(detectVariantFromEfuse({ psramCap: null, psramVendor: null }).variant, null);
  // The label is what the user reads next to the verdict.
  assert.match(detectVariantFromEfuse({ psramCap: 1, psramVendor: 'AP_3v3' }).psramLabel,
    /8MB/, 'the 8MB reading is shown to the user verbatim');
}

{
  const table = [
    [null,     'ospi',            'unknown',  'NOT_DETECTED'],
    [null,     'lilygo-t-embed',  'unknown',  'NOT_DETECTED'],
    ['ospi',   'ospi',            'match',    'MATCH'],
    ['qspi',   'qspi',            'match',    'MATCH'],
    ['ospi',   'qspi',            'mismatch', 'MISMATCH'],
    ['qspi',   'ospi',            'mismatch', 'MISMATCH'],
    ['ospi',   'lilygo-t-embed',  'unknown',  'TEMBED_NEEDS_CONFIRMATION'],
    ['qspi',   'lilygo-t-embed',  'unknown',  'TEMBED_NEEDS_CONFIRMATION'],
    // Rule 2 must run before rule 3: a T-Embed archive is never a match
    // "no matter what was detected" — including the
    // degenerate case where `detected` itself happens to be
    // 'lilygo-t-embed'. Without this row, swapping rules 2 and 3 is
    // invisible to this table: every other row has detected !== archive
    // whenever archive is 'lilygo-t-embed', so the two rule orderings
    // never disagree on them.
    ['lilygo-t-embed', 'lilygo-t-embed', 'unknown', 'TEMBED_NEEDS_CONFIRMATION'],
  ];
  for (const [detected, archive, status, reason] of table) {
    const v = compareVariant(detected, archive);
    assert.equal(v.status, status, `${detected} vs ${archive} status`);
    assert.equal(v.reason, reason, `${detected} vs ${archive} reason`);
    // The invariant, asserted as a property rather than re-listing booleans.
    assert.equal(v.requiresOverride, v.status !== 'match',
      `${detected} vs ${archive}: override is required exactly when it is not a match`);
    assert.equal(v.detected, detected, 'the verdict carries the detection back');
  }
}

{
  // T-Embed is never reachable by inference — no eFuse reading maps to it.
  assert.ok(!Object.values(PSRAM_CAP_TO_VARIANT).includes('lilygo-t-embed'),
    'no PSRAM capacity may map to the T-Embed build');
}

// ---- githubReleases -------------------------------------------------------

const rel = (tag, extra = {}) => ({
  tag_name: tag,
  draft: false,
  prerelease: false,
  published_at: '2026-09-01T09:12:00Z',
  html_url: `https://github.com/esp32-si4732/ats-mini/releases/tag/${tag}`,
  assets: [
    { name: `ats-mini-${tag}-ospi.zip`, browser_download_url: `https://x/${tag}/ospi.zip` },
    { name: `ats-mini-${tag}-qspi.zip`, browser_download_url: `https://x/${tag}/qspi.zip` },
    { name: `ats-mini-${tag}-lilygo-t-embed.zip`, browser_download_url: `https://x/${tag}/te.zip` },
  ],
  ...extra,
});

{
  const out = normalizeReleases([rel('v2.38')]);
  assert.equal(out.length, 1);
  assert.equal(out[0].tag, 'v2.38');
  assert.equal(out[0].version, '2.38', 'the leading v is stripped for display');
  assert.deepEqual(out[0].assets.map((a) => a.variant),
    ['ospi', 'qspi', 'lilygo-t-embed'],
    'every shipped variant is recognised, T-Embed included');
}

{
  const out = normalizeReleases([
    rel('v2.38'),
    rel('v2.37', { draft: true }),
    rel('v2.36', { prerelease: true }),
    rel('v2.35'),
  ]);
  assert.deepEqual(out.map((r) => r.tag), ['v2.38', 'v2.35'],
    'drafts and prereleases never reach the picker');
}

{
  const many = Array.from({ length: 12 }, (_, i) => rel(`v2.${40 - i}`));
  const out = normalizeReleases(many);
  assert.equal(out.length, RELEASES_LIMIT);
  assert.equal(out[0].tag, 'v2.40', 'newest first, order preserved');
  assert.equal(normalizeReleases(many, { limit: 2 }).length, 2);
}

{
  assert.deepEqual(normalizeReleases(null), [], 'a null payload degrades to empty');
  assert.deepEqual(normalizeReleases({ message: 'API rate limit exceeded' }), [],
    'a GitHub error object degrades to empty rather than throwing');
  assert.deepEqual(normalizeReleases([rel('nightly')]), [],
    'a tag that is not a version is dropped');
}

{
  // Real upstream release, published 2026-09-11, draft=false prerelease=false.
  // An end-anchored version pattern drops it and the picker silently hides
  // the newest firmware there is.
  const out = normalizeReleases([rel('v2.38-3-g6b81d91')]);
  assert.equal(out.length, 1, 'a git-describe tag is an ordinary release');
  assert.equal(out[0].version, '2.38-3-g6b81d91', 'the whole version survives, suffix included');
  assert.deepEqual(out[0].assets.map((a) => a.variant),
    ['ospi', 'qspi', 'lilygo-t-embed']);
}

{
  // That release also ships -ota.bin assets: the app partition alone, which
  // belongs at 0x10000. Listing them as archives would invite a 0x0 write.
  const out = normalizeReleases([rel('v2.38-3-g6b81d91', {
    assets: [
      { name: 'ats-mini-v2.38-3-g6b81d91-ospi.zip', browser_download_url: 'https://x/a.zip' },
      { name: 'ats-mini-v2.38-3-g6b81d91-ospi-ota.bin', browser_download_url: 'https://x/a.bin' },
      { name: 'CHANGELOG.md', browser_download_url: 'https://x/c.md' },
    ],
  })]);
  assert.deepEqual(out[0].assets.map((a) => a.kind), ['archive', 'ota', 'other'],
    'archives, OTA images and everything else are told apart');
  // Property: the OTA asset still names its variant — it is classified, not discarded.
  const ota = out[0].assets.find((a) => a.kind === 'ota');
  assert.equal(ota.variant, 'ospi');
}

{
  const out = normalizeReleases([rel('v2.38', {
    assets: [{ name: 'CHANGELOG.md', browser_download_url: 'https://x/c.md' }],
  })]);
  assert.equal(out[0].assets[0].variant, null,
    'an asset with no variant in its name is listed with a null variant');
}

// ---- parseReleaseVersion / newestRelease (the update notice) -------------

{
  // The radio reports VER_APP as a packed int (2.41 -> 241); a release tag
  // has to land on the same scale to be compared with it.
  assert.equal(parseReleaseVersion('2.42'), 242);
  assert.equal(parseReleaseVersion('2.38-3-g6b81d91'), 238,
    'a git-describe build between releases compares as its base version, as the radio reports it');
  assert.equal(parseReleaseVersion('3.05'), 305);
  assert.equal(parseReleaseVersion('nightly'), null, 'a non-version string is not a version');
  assert.equal(parseReleaseVersion(undefined), null);
}

{
  const out = normalizeReleases([rel('v2.40'), rel('v2.42'), rel('v2.41')]);
  assert.equal(newestRelease(out).version, '2.42',
    'the highest version wins, whatever order GitHub listed them in');
}

{
  // Two releases on the same base version: the one GitHub lists first is the
  // later publication, so it is the one to point at.
  const out = normalizeReleases([rel('v2.42-3-gabc1234'), rel('v2.42')]);
  assert.equal(newestRelease(out).version, '2.42-3-gabc1234');
}

{
  assert.equal(newestRelease([]), null, 'no releases, no newest');
  assert.equal(newestRelease(normalizeReleases([rel('nightly')])), null);
  assert.equal(newestRelease(null), null, 'a failed fetch degrades to null, never throws');
}

// ---- flashPlan -------------------------------------------------------

{
  // The otadata reset. Every official release archive ships boot_app0.bin
  // (seen in v2.42: 8 KiB, for 0xe000). The table has two app slots, and a
  // radio updated over Wi-Fi ("Update FW") boots the second one; writing the
  // app to the first without resetting otadata leaves it booting the old
  // firmware. So three-file writes boot_app0 too, when the archive has it.
  const root = 'ats-mini-v2.42-qspi/';
  const withOtaReset = await parseFirmwareArchive(buildZip([
    { name: root },
    { name: `${root}ats-mini.ino.merged.bin`, data: bin(0xff, 512) },
    { name: `${root}ats-mini.ino.partitions.bin`, data: bin(0xaa, 3072) },
    { name: `${root}ats-mini.ino.bootloader.bin`, data: bin(0xbb, 19968) },
    { name: `${root}boot_app0.bin`, data: bin(0xdd, 8192) },
    { name: `${root}ats-mini.ino.bin`, data: bin(0xcc, 4096) },
  ]));
  assert.equal(withOtaReset.files.bootApp0.length, 8192, 'boot_app0.bin is read when present');
  const plan = buildFlashPlan(withOtaReset, 'three-file');
  assert.deepEqual(plan.map((e) => e.address), [0x0, 0x8000, 0xe000, 0x10000],
    'bootloader, partitions, the otadata reset, app: ascending');
  assert.equal(plan.find((e) => e.address === 0xe000).data.length, 8192);
  assert.equal(FLASH_ADDRESSES.bootApp0, 0xe000);

  const without = await parseFirmwareArchive(atsArchive());
  assert.equal(without.files.bootApp0, null, 'an archive without it is still accepted');
  assert.equal(buildFlashPlan(without, 'three-file').length, 3, 'and flashed as before');
}

{
  const archive = await parseFirmwareArchive(atsArchive());

  const three = buildFlashPlan(archive, 'three-file');
  assert.equal(three.length, 3, 'three-file writes exactly the three images');
  assert.deepEqual(three.map((e) => e.address), [0x0, 0x8000, 0x10000],
    'ascending address order, at the documented offsets');
  // Property: each entry carries the bytes for the image that belongs at
  // its address, checked by length rather than by a predicted index.
  const byAddress = Object.fromEntries(three.map((e) => [e.address, e.data]));
  assert.equal(byAddress[0x0].length, archive.files.bootloader.length);
  assert.equal(byAddress[0x8000].length, archive.files.partitions.length);
  assert.equal(byAddress[0x10000].length, archive.files.app.length);
  assert.ok(three.every((e) => e.data instanceof Uint8Array),
    'esptool-js 0.6 takes Uint8Array, not a binary string');

  const merged = buildFlashPlan(archive, 'merged');
  assert.equal(merged.length, 1, 'merged is a single write');
  assert.equal(merged[0].address, FLASH_ADDRESSES.merged);
  assert.equal(merged[0].data.length, archive.files.merged.length);

  // The merged image spans the whole flash, so mixing it into a three-file
  // plan would overwrite the other two writes. Stated as identity, not as a
  // length coincidence: the plan's payloads ARE the three separate images.
  assert.ok(three.every((e) => e.data === archive.files.bootloader
    || e.data === archive.files.partitions
    || e.data === archive.files.app),
    'a three-file plan carries only the three separate images');
  assert.ok(!three.some((e) => e.data === archive.files.merged),
    'the merged image never appears in a three-file plan');

  // A bare message string as assert.throws' second argument is taken as
  // the assertion's OWN failure message, not a validator — it would pass
  // for ANY thrown error, including an unrelated TypeError from a typo.
  // A regex/validator argument is what actually pins the thrown error.
  assert.throws(() => buildFlashPlan(archive, 'auto'), /Unknown flash mode/,
    'an unknown mode throws rather than picking one');
  assert.throws(() => buildFlashPlan(archive, undefined), /Unknown flash mode/,
    'there is no default mode — merged wipes settings, three-file does not');
}

{
  // classifyRawImage: the address comes from the image, never from an
  // assumption. Build both shapes by placing the esp_app_desc magic where
  // each real image carries it.
  const APP_DESC_MAGIC = [0x32, 0x54, 0xcd, 0xab]; // 0xABCD5432, little-endian
  const withDescAt = (size, imageStart) => {
    const b = new Uint8Array(size);
    b[0] = 0xe9;
    b.set(APP_DESC_MAGIC, imageStart + 24 + 8);
    return b;
  };

  const appImage = withDescAt(0x40000, 0);
  assert.deepEqual(classifyRawImage(appImage), { kind: 'app', address: 0x10000 },
    'an OTA/app image is written at 0x10000, never at 0x0');

  const mergedImage = withDescAt(0x800000, 0x10000);
  assert.deepEqual(classifyRawImage(mergedImage), { kind: 'merged', address: 0x0 });

  // Rule order: a merged image also contains an app image further in, so a
  // classifier that probed 0x20 first would still call this merged only by
  // luck. Pin that both descriptors present resolves to merged.
  const both = withDescAt(0x800000, 0x10000);
  both.set(APP_DESC_MAGIC, 0 + 24 + 8);
  assert.equal(classifyRawImage(both).kind, 'merged',
    'the 0x10000 probe wins when both are present');

  assert.deepEqual(classifyRawImage(new Uint8Array(64)), { kind: 'unknown', address: null },
    'a file too short to probe is unknown, not merged');
  assert.deepEqual(classifyRawImage(new Uint8Array(0x800000)), { kind: 'unknown', address: null },
    'a large file with no descriptor anywhere is unknown, not merged');

  // The wizard hands this function whatever File.arrayBuffer() returns — a raw
  // ArrayBuffer, not a view — exactly like parseFirmwareArchive already
  // accepts both. A DataView built from a bare ArrayBuffer's own (absent)
  // `.buffer`/`.byteOffset` would throw instead of classifying.
  assert.deepEqual(classifyRawImage(appImage.buffer), { kind: 'app', address: 0x10000 },
    'accepts a raw ArrayBuffer directly, not only a Uint8Array view');

  // The esp_app_desc magic alone is not sufficient: a non-ESP file that
  // happens to carry that same 4-byte word at 0x20 must not be offered a
  // 0x10000 write just because of it. Requiring the real ESP image magic
  // (0xE9) at offset 0 first is what rules this out.
  const notAnEspImage = withDescAt(0x40000, 0);
  notAnEspImage[0] = 0x00;
  assert.deepEqual(classifyRawImage(notAnEspImage), { kind: 'unknown', address: null },
    'a non-ESP file that happens to carry the app-desc magic at 0x20 is not classified as app');
}

// ---- installer message coverage -------------------------------------------

// Every machine code the installer page renders text for is enumerated from
// the SOURCE that throws it, not from a list typed out here: rename a code in
// zipReader.js or firmwareArchive.js and this block stops finding its message
// instead of the page silently losing one. (The ten FLASH_ERROR_CODES get the
// same treatment in scripts/test-flasher.mjs, which is where esptool-js can be
// substituted.)
{
  const readSource = (name) =>
    fs.readFileSync(new URL(`../src/functions/${name}`, import.meta.url), 'utf8');

  const codesThrownBy = (text) => {
    const found = new Set();
    const re = /new (?:ZipFormatError|FirmwareArchiveError)\([\s\S]*?,\s*'([A-Z_]+)'/g;
    let hit;
    while ((hit = re.exec(text))) found.add(hit[1]);
    return found;
  };

  const archiveCodes = new Set([
    ...codesThrownBy(readSource('zipReader.js')),
    ...codesThrownBy(readSource('firmwareArchive.js')),
  ]);
  assert.ok(archiveCodes.size >= 8,
    `expected at least the eight documented archive codes, found ${[...archiveCodes].join(', ')}`);

  // compareVariant's four verdicts, driven rather than transcribed.
  const variantReasons = new Set([
    compareVariant(null, 'ospi').reason,
    compareVariant('ospi', 'lilygo-t-embed').reason,
    compareVariant('ospi', 'ospi').reason,
    compareVariant('ospi', 'qspi').reason,
  ]);
  assert.deepEqual([...variantReasons].sort(),
    ['MATCH', 'MISMATCH', 'NOT_DETECTED', 'TEMBED_NEEDS_CONFIRMATION']);

  for (const locale of ['en', 'pl', 'it', 'de']) {
    const messages = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/FirmwarePage.json`, import.meta.url), 'utf8'));
    // Failure advice lives in the lazy HelpFirmware namespace (FirmwarePage
    // ships in every page's HTML); only the UNKNOWN fallback stays global.
    const help = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/HelpFirmware.json`, import.meta.url), 'utf8'));
    for (const code of archiveCodes) {
      assert.equal(typeof help.errors?.[code], 'string',
        `${locale}/HelpFirmware.json has no errors.${code}`);
    }
    for (const reason of variantReasons) {
      assert.equal(typeof messages.verdict?.[reason], 'string',
        `${locale}/FirmwarePage.json has no verdict.${reason}`);
    }
    assert.equal(typeof messages.errors?.UNKNOWN, 'string',
      `${locale}/FirmwarePage.json has no errors.UNKNOWN fallback`);
  }
}

// ---- the installer's variant verdict must track the LIVE detection ---------

// Regression pin. The wizard used to compute
// `compareVariant(...)` once, when the archive was loaded, and store the
// result in `image` state. `detectedVariant` recomputes from `chipInfo`, and
// re-running step 2 against a SECOND radio changes it without touching
// `image` — so the stored verdict kept answering for the FIRST radio. The
// page rendered, in green: "The chip reports QSPI (2 MB PSRAM) hardware and
// this image is the OSPI (8 MB PSRAM) build. They match.", offered no
// override checkbox, and let the write proceed on the risk checkbox alone.
// Reproduced in a browser before the fix and again after it.
//
// Asserted against the component SOURCE, not a rendered component: this repo
// has no React test harness (no test framework by design), so
// FirmwareWizard cannot be mounted from here. The browser pass covers the
// rendered behaviour; this keeps the shape from regressing between passes.
//
// The property being defended is one sentence: **the verdict shown for a
// loaded archive is a function of the detection that is current NOW, not of
// the detection that was current when the file was read.** `compareVariant`
// being pure is not enough on its own — it is `compareVariant`'s *caller* that
// can go stale, and it can do so in more than one shape. Each assertion below
// closes one of those shapes, and each names the shape it closes.
{
  const wizard = fs.readFileSync(
    new URL('../src/components/FirmwareWizard/FirmwareWizard.js', import.meta.url), 'utf8');

  // Shape 1 — the original bug: the answer computed once and parked in state.
  const setImageArchive = /setImage\(\s*\{\s*kind:\s*'archive'[\s\S]*?\}\s*\)/.exec(wizard);
  assert.ok(setImageArchive, 'could not find the archive setImage call in FirmwareWizard.js');
  assert.ok(!/\bverdict\s*:/.test(setImageArchive[0]),
    'FirmwareWizard stores a `verdict` on the archive image again — it goes stale the '
    + 'moment step 2 is re-run against a different radio. Derive it at render instead.');

  // Shape 1, generalised: nothing derived from the detection may be frozen into
  // that object under ANY key name. `classification` (raw images) is fine and
  // stays allowed — it is read out of the file's own header bytes, not compared
  // against live hardware, so no later re-detect can invalidate it.
  assert.ok(!/detectedVariant/.test(setImageArchive[0]),
    'the archive object stored in state must not carry anything computed from '
    + '`detectedVariant` — whatever key it is called, it freezes one radio\'s answer '
    + 'and keeps showing it for the next radio.');

  // Shape 2 — the same bug wearing a hook. A memo keyed on `image` recomputes
  // only when the FILE changes, so a re-detect leaves the old verdict on screen
  // exactly as the stored copy did; a wrong dependency array is the single most
  // likely way this line gets "optimised" back into the bug. There is nothing to
  // memoise here anyway: `compareVariant` is a handful of comparisons.
  assert.ok(!/const archiveVerdict\s*=\s*use(Memo|Callback|Ref)/.test(wizard),
    'archiveVerdict must not be memoised — a wrong dependency array reintroduces the '
    + 'same staleness bug in a different shape');

  // Shape 3 — the comparison must actually be fed the live detection. Kept
  // because "the current detection reaches compareVariant" is a real constraint,
  // but it is matched by SHAPE, so read the message before editing either side.
  // Shape 4 — indirection. Every assertion above reads literal text at one call
  // site, so computing the comparison into an intermediate first and storing
  // THAT under a new key walks straight past all of them:
  //
  //     const atLoad = compareVariant(detectedVariant, archive.variant);
  //     setImage({ kind: 'archive', name: file.name, archive, atLoad });
  //
  // Verified: that patch leaves this suite exiting 0 without the assertion
  // below. Rather than attempt data-flow analysis, pin the stronger invariant
  // the component actually satisfies — there is exactly ONE place that compares
  // a detection against an archive, and shape 3 below already pins that place
  // to the `archiveVerdict` derivation. Any indirection reintroduction either
  // adds a second call site (caught here) or moves the only one off the
  // derivation (caught there).
  //
  // Counted over the source with comments stripped, so prose mentioning the
  // function cannot inflate the count. The `[^:]` guard on the line-comment
  // pattern keeps `https://` URLs in string literals intact.
  const withoutComments = wizard
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const callSites = withoutComments.match(/\bcompareVariant\s*\(/g) || [];
  assert.equal(callSites.length, 1,
    `FirmwareWizard.js calls compareVariant ${callSites.length} times; expected exactly 1.\n`
    + '      One comparison, in one place, is what makes the shape assertions here\n'
    + '      sufficient. A SECOND call site is almost always a verdict being computed\n'
    + '      somewhere it will be stored rather than rendered — the original Critical,\n'
    + '      reached through an intermediate variable instead of an inline property.\n'
    + '      If you extracted the derivation into a same-file helper, the count stays 1\n'
    + '      and it is the archiveVerdict assertion below that will trip instead; widen\n'
    + '      that pattern. If you genuinely need two comparisons, widen THIS assertion and\n'
    + '      say in the commit message which second place compares a live detection\n'
    + '      against an archive, and why it cannot go stale.');

  const derived = /const archiveVerdict\s*=[\s\S]{0,300}?;/.exec(wizard);
  assert.ok(derived, 'could not find the archiveVerdict assignment in FirmwareWizard.js');
  assert.match(derived[0], /compareVariant\(\s*detectedVariant\s*,/,
    'archiveVerdict must be computed from the LIVE `detectedVariant` on every render.\n'
    + '      This assertion matches one specific shape:\n'
    + '        const archiveVerdict = <cond> ? compareVariant(detectedVariant, …) : null;\n'
    + '      Other shapes can be equally correct and will still trip this — extracting a\n'
    + '      helper (`const archiveVerdict = computeArchiveVerdict(detectedVariant, image);`)\n'
    + '      is per-render and live, and is a legitimate refactor. If that is what you did,\n'
    + '      widen this pattern to cover the new shape. Do NOT contort the component to\n'
    + '      satisfy the regex, and do NOT delete the assertion: what it exists to forbid is\n'
    + '      any version of this line that reads a value computed from an EARLIER detection.');

  // WHAT THIS PIN DOES NOT CATCH — read this before trusting it.
  //
  // Every assertion above constrains the SHAPE OF THE CODE, not its behaviour.
  // None of them renders the component, drives a re-detect, or looks at what
  // ends up on screen; they read the file as text and match patterns in it.
  // That makes this a tripwire, not a proof, and the difference is worth being
  // blunt about: the failure this whole sub-thread came from was a version of
  // this pin that looked sturdier than it was, and passed cleanly on the
  // Critical reintroduced as a `useMemo`.
  //
  // Regex will never close every shape. Known gaps, not hypothetical ones:
  //   - data flow of any kind. The compareVariant call count above closes the
  //     one indirection route that exists today; a refactor that keeps the count
  //     at 1 while smuggling a stale value through another variable would pass.
  //   - anything outside this one file. A consumer reading a stale verdict from
  //     somewhere else entirely is invisible here.
  //   - whether the rendered text, the override checkbox and the write gate
  //     actually agree with the verdict. That was checked in a browser, by hand,
  //     and nothing re-checks it on every run.
  //
  // These assertions exist in this form because the repo has no React test
  // harness and no test framework, by design — the component
  // cannot be mounted from a plain-Node suite. The real guarantee is not any
  // pattern above: it is that `archiveVerdict` is a plain per-render `const`,
  // recomputed from whatever `detectedVariant` currently is, with no cached copy
  // of it anywhere.
  //
  // If anyone ever adds a React testing setup to this repo, DELETE this whole
  // block and replace it with the behavioural test it is standing in for:
  // render the wizard, load an OSPI archive against a detected OSPI chip, assert
  // a match with no override offered, change the detection to QSPI, and assert
  // the verdict becomes a mismatch and the write button is refused until the
  // override is ticked. That test would be shorter than this comment and would
  // catch every shape above plus the three gaps it cannot.
}

// ---- the write-lock navigation predicate ----------------------------------

// The half that can actually be driven here.
//
// The defect: `busy` disables every BUTTON in the wizard and no LINK anywhere
// on the page. During `busy === 'write'` the page still offered the
// recovery-guide link about 15 px above the risk checkbox, the page's own
// "Back to controller", and every SiteFooter entry. next-intl's <Link> is a
// client-side route change — no unload, so `beforeunload` never fires — and
// the wizard's unmount effect calls flasherService.disconnect(), closing the
// port mid-writeFlash(). That truncates the application image on a three-file
// write and the BOOTLOADER on a merged one, the case the recovery guide says
// needs BOOT/RESET buttons some boards do not have. Silently, too: the
// component is gone, so no WRITE_FAILED copy renders.
//
// Unlike the verdict pin below, this block is BEHAVIOURAL. The blocking is
// three lines of DOM in the component, but the EXEMPTIONS are where the risk
// sits — every one of them is a click that must keep working while a write
// runs — so they live in firmwareWriteLock.js and are driven for real here.
{
  const HERE = 'https://atsminiradio.com/en/firmware';
  const click = (over = {}) => shouldBlockNavigation({
    button: 0, currentUrl: HERE,
    anchor: { href: '/en/guides/firmware-backup-recovery', target: null, hasDownload: false },
    ...over,
  });

  assert.equal(click(), true,
    'a plain left click on a same-origin in-app link during a write must be blocked');
  assert.equal(click({ anchor: { href: '/', target: null, hasDownload: false } }), true,
    'the page\'s own "Back to controller" link is blocked like any other route change');
  assert.equal(click({ anchor: { href: 'https://atsminiradio.com/pl/gear', target: null, hasDownload: false } }), true,
    'an absolute same-origin href is blocked too, not only a relative one');

  // THE exemption that matters most. The backup is an <a download href="blob:…">
  // and it is the only copy of the image the radio had before this write —
  // blocking it would take the way back away at exactly the moment it matters.
  assert.equal(click({
    anchor: { href: 'blob:https://atsminiradio.com/9f0b', target: null, hasDownload: true },
  }), false, 'the backup download link is never blocked');
  assert.equal(click({
    anchor: { href: '/en/anything', target: null, hasDownload: true },
  }), false, 'any `download` link is exempt — the browser saves it instead of navigating');

  // These open somewhere else and leave this document, and this write, alone.
  assert.equal(click({
    anchor: { href: 'https://github.com/esp32-si4732/ats-mini/releases', target: '_blank', hasDownload: false },
  }), false, 'the release-asset and GitHub links are target="_blank" and must keep working');
  // SAME-ORIGIN and target="_blank". Deliberately separate from the line
  // above: that one is also cross-origin, so it stays green even with the
  // `target` check deleted — verified by mutation. This is the case that
  // actually pins the exemption.
  assert.equal(click({
    anchor: { href: '/en/guides/installing-firmware', target: '_blank', hasDownload: false },
  }), false, 'a same-origin target="_blank" link opens a new tab and leaves this one writing');
  assert.equal(click({
    anchor: { href: '/en/guides/installing-firmware', target: '_self', hasDownload: false },
  }), true, 'target="_self" IS this document, so it is blocked like a bare link');
  assert.equal(click({ metaKey: true }), false, 'cmd-click opens a new tab; this one stays put');
  assert.equal(click({ ctrlKey: true }), false, 'ctrl-click opens a new tab; this one stays put');
  assert.equal(click({ shiftKey: true }), false, 'shift-click opens a new window');
  assert.equal(click({ altKey: true }), false, 'alt-click downloads rather than navigates');
  assert.equal(click({ button: 1 }), false, 'middle click opens a new tab');
  assert.equal(click({ button: 2 }), false, 'right click opens a context menu, it does not navigate');

  // Cross-origin means a full document navigation, which DOES fire
  // `beforeunload` — the browser's own prompt is a better answer than an
  // invisibly eaten click.
  assert.equal(click({
    anchor: { href: 'https://esp32-si4732.github.io/ats-mini/', target: null, hasDownload: false },
  }), false, 'cross-origin navigation is left to beforeunload');

  // Not route changes at all.
  assert.equal(click({ anchor: { href: '#fw-risk', target: null, hasDownload: false } }), false,
    'a same-page fragment jump unmounts nothing');
  assert.equal(click({ anchor: { href: 'mailto:contact@atsminiradio.com', target: null, hasDownload: false } }), false,
    'mailto: is not a route change');
  assert.equal(click({ anchor: null }), false, 'a click that hit no anchor is not navigation');
  assert.equal(click({ anchor: { href: '', target: null, hasDownload: false } }), false,
    'an empty href is not a destination');
  assert.equal(click({ defaultPrevented: true }), false,
    'something already handled this click — claiming to have blocked navigation would be a lie');
  assert.equal(shouldBlockNavigation(null), false, 'a missing descriptor blocks nothing');
  assert.equal(click({ currentUrl: undefined }), false,
    'with no current URL there is nothing to compare an origin against, so nothing is blocked');

  // A fragment on a DIFFERENT path is still a route change.
  assert.equal(click({ anchor: { href: '/en/guides#memory', target: null, hasDownload: false } }), true,
    'a fragment on another path is a route change, not an in-page jump');
}

// ---- wizard state that must not outlive what it describes -----------------

// Three reproduced defects, all of which close in the same two
// places. Source-shape assertions, for the same reason the verdict pin above
// gives: no React harness in this repo, so the component cannot be mounted
// from plain Node. Read that pin's "WHAT THIS PIN DOES NOT CATCH" note — it
// applies here word for word, and these assertions are weaker still, because
// unlike `archiveVerdict` there is no single expression that carries the
// whole property.
//
// What each defect was:
//   (a) `override` reset in loadFile/clearImage/toggleRawMode but not on
//        re-detect. A board reading `psramCap: 0` gives NOT_DETECTED; tick
//        the override, re-detect successfully, and the verdict becomes
//        MISMATCH while the write button goes from disabled to ENABLED with
//        no new user action. The same staleness the derived verdict already
//        fixed, one level up: the verdict was unfrozen, the consent to it
//        was not.
//   (b) `detectChip` cleared neither `backup` nor `backupUrlRef`. Back up
//        radio A, swap the cable, Connect and Detect radio B: the Backup
//        button stays disabled on `backupAlreadyRead`, the write gate is
//        satisfied, and B is written while the only saved file came from A.
//        A backup is the one step of this flow that cannot be redone after
//        the fact.
//   (c) `takePort` set a new port without invalidating the old radio's
//        detection. `chipInfo`/`archiveVerdict` still described A, the step
//        jumped to 5, and `flasherService.write()` used `_loader` — still
//        bound to A's transport, so the write did not even reach B.
{
  const wizard = fs.readFileSync(
    new URL('../src/components/FirmwareWizard/FirmwareWizard.js', import.meta.url), 'utf8');

  /**
   * The body of a `const <name> = useCallback(async? … }, [deps]);` block,
   * WITH COMMENTS STRIPPED.
   *
   * Stripping is not tidiness, it is the difference between a pin and a
   * decoration. Verified by mutation: with comments left in, deleting the
   * real `setBackup(null);` call from forgetRadio left this suite green,
   * because the very next line is a comment that mentions `setBackup(null)`
   * by name while explaining it. The same trap the verdict pin above hit
   * from the other direction, where prose naming compareVariant would have
   * inflated its call count.
   *
   * The `[^:]` guard on the line-comment pattern keeps `https://` inside
   * string literals intact — same pattern as `withoutComments` above.
   */
  const strip = (text) => text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');

  const callback = (name) => {
    const start = wizard.indexOf(`const ${name} = useCallback(`);
    assert.ok(start > 0, `could not find the ${name} callback in FirmwareWizard.js`);
    const end = wizard.indexOf('\n  }, [', start);
    assert.ok(end > start, `could not find the end of the ${name} callback in FirmwareWizard.js`);
    return strip(wizard.slice(start, end));
  };

  // Every whole-file assertion below reads this, never `wizard` itself — the
  // comments in this component describe the very code being pinned, often
  // quoting it, so an un-stripped match can be satisfied by the explanation
  // of a line that is no longer there.
  const wizardCode = strip(wizard);

  // --- (a) ---
  assert.match(callback('detectChip'), /setOverride\(false\)/,
    'detectChip must clear `override`. It is consent to a SPECIFIC verdict, and a\n'
    + '      re-detect can change that verdict — including from NOT_DETECTED (write\n'
    + '      disabled) to MISMATCH (write ENABLED on the already-ticked override).');

  // --- (b) + (c) ---
  // One reset path, reached from takePort when the picked port is not the one
  // already held. Matched by NAME rather than by inlining, so the component
  // stays readable; if the helper is renamed, rename it here too and say so.
  const forget = callback('forgetRadio');
  for (const [setter, why] of [
    ['setChipInfo(null)', 'the detection describes the OLD radio'],
    ['setImage(null)', 'the loaded image was chosen against the OLD radio\'s verdict'],
    ['setOverride(false)', 'the override is consent about the OLD radio\'s verdict'],
    ['setBackup(null)', 'the backup was read off the OLD radio and satisfies the write gate'],
  ]) {
    assert.ok(forget.includes(setter),
      `forgetRadio must call ${setter} — ${why}.`);
  }
  assert.match(forget, /URL\.revokeObjectURL\(backupUrlRef\.current\)/,
    'forgetRadio must revoke the old radio\'s backup object URL; setBackup(null)\n'
    + '      unmounts the only link to it, so leaving it alive just pins the whole\n'
    + '      8 MB read in memory with nothing able to reach it.');

  const take = callback('takePort');
  assert.match(take, /picked\s*!==\s*port/,
    'takePort must compare the picked port against the one already held. Chromium\n'
    + '      returns the SAME SerialPort object for a port already granted to this\n'
    + '      page, so identity is what distinguishes "re-picked the same radio" from\n'
    + '      "a different unit".');
  assert.match(take, /forgetRadio\(\)/,
    'takePort must run the reset path when the port changes.');
  assert.match(take, /flasherService\.disconnect\(\)/,
    'takePort must drop the esptool-js transport when the port changes: `_loader`\n'
    + '      still points at the PREVIOUS radio\'s transport, so a write launched\n'
    + '      before the next detect goes to the old radio, and the old port stays\n'
    + '      open and locked in the meantime.');

  // --- The write lock, the half that is not behavioural ---
  // firmwareWriteLock.js is driven for real above; what cannot be driven from
  // here is that the component actually WIRES it up, and to the right phase.
  assert.match(wizardCode, /const devicePhase = busy === 'write' \|\| busy === 'backup' \? busy : null;/,
    'the navigation lock must arm for `write` AND `backup`, and for nothing else.\n'
    + '      The two are locked for DIFFERENT reasons and the distinction is load-\n'
    + '      bearing in the user-facing copy: an interrupted write can leave the\n'
    + '      receiver unable to start, while an interrupted backup damages nothing —\n'
    + '      it merely throws away a long read of the one thing that can only be\n'
    + '      captured while the radio still works. `detect` and `port` are momentary\n'
    + '      and `load` never touches the device, so locking the whole site during\n'
    + '      them would be an obstacle with nothing behind it.');
  assert.match(wizardCode, /window\.addEventListener\('beforeunload'/,
    'a write in flight must warn before the DOCUMENT unloads (tab close, reload,\n'
    + '      an external link) — the same pattern useAudioRecording.js uses.');
  assert.match(wizardCode, /document\.addEventListener\('click', \w+, true\)/,
    'a write in flight must also intercept clicks in the CAPTURE phase. Client-side\n'
    + '      <Link> navigation fires no unload at all, so beforeunload is blind to it;\n'
    + '      capture phase is what runs before Next\'s own handler on the anchor.');
  assert.match(wizardCode, /document\.removeEventListener\('click', \w+, true\)/,
    'the capture listener must be removed on cleanup, with the same `true` — a\n'
    + '      removeEventListener whose capture flag does not match removes nothing,\n'
    + '      and the lock would then outlive the write it was guarding.');
  assert.ok(!/guideLink: chunks => <Link/.test(wizardCode),
    'the wizard\'s guide links must go through the `guideChunk` helper, which renders\n'
    + '      them as plain text while a write is running. A link that looks live and\n'
    + '      does nothing is worse than a sentence that plainly is not a link — and\n'
    + '      the recovery-guide one sits ~15 px above the checkbox the user just\n'
    + '      ticked. (They stay written as `chunks => guideChunk(HREF, chunks)` rather\n'
    + '      than a curried `guideChunk(HREF)` so scripts/test-messages.mjs can still\n'
    + '      see a renderer bound to the <guideLink> tag.)');
  assert.match(wizardCode, /const guideChunk = useCallback\(\s*\(href, chunks\) => \(writing \? chunks :/,
    'guideChunk must render plain text (not a <Link>) while `writing`.');
  assert.match(wizardCode, /t\(`writeLock\.banner\.\$\{devicePhase\}`\)/,
    'there must be a VISIBLE reason navigation is refused, and it must name the\n'
    + '      phase. Silently inert text is the failure mode this check is about;\n'
    + '      a banner that says the firmware is being WRITTEN while a backup is\n'
    + '      being read is the second failure mode, added when the lock grew to\n'
    + '      cover reads — it would tell a user their radio is at risk of not\n'
    + '      starting during an operation that cannot harm it.');

  // --- the error-code set the page has copy for ---
  // KNOWN_ERROR_CODES is what decides whether a thrown code renders its own
  // message or falls through to errors.UNKNOWN's "no specific advice for
  // this". A code added to a thrower and not added here degrades silently:
  // the page still renders, just unhelpfully, at the moment someone is
  // holding a radio they cannot flash.
  const knownSet = /const KNOWN_ERROR_CODES = new Set\(\[([\s\S]*?)\]\);/.exec(wizardCode);
  assert.ok(knownSet, 'could not find KNOWN_ERROR_CODES in FirmwareWizard.js');
  const archiveCodesThrown = new Set();
  for (const name of ['zipReader.js', 'firmwareArchive.js']) {
    const text = fs.readFileSync(new URL(`../src/functions/${name}`, import.meta.url), 'utf8');
    const re = /new (?:ZipFormatError|FirmwareArchiveError)\([\s\S]*?,\s*'([A-Z_]+)'/g;
    let hit;
    while ((hit = re.exec(text))) archiveCodesThrown.add(hit[1]);
  }
  for (const codeName of archiveCodesThrown) {
    assert.ok(knownSet[1].includes(`'${codeName}'`),
      `FirmwareWizard's KNOWN_ERROR_CODES is missing '${codeName}', which zipReader.js or\n`
      + '      firmwareArchive.js throws. Without it the page renders errors.UNKNOWN\n'
      + '      instead of the message written for it.');
  }
}

{
  // REGRESSION: the navigation lock originally covered `write` only, so a
  // backup — an 8 MB read that takes minutes — could be aborted by any link,
  // the language switcher or the Back button, with no warning. A backup is
  // the one step the recovery guide calls unrepeatable: it can only be taken
  // while the radio still works.
  //
  // WHAT THIS PIN CANNOT PROVE, same caveat as the archiveVerdict pin above:
  // these are source-shape assertions, not behaviour. They constrain which
  // phases arm the lock and that every armed phase has copy in every locale.
  // They cannot show that the listeners actually fire, that `stopPropagation`
  // is reached, or that the confirm is honoured. Replace them with a
  // behavioural test if a React harness is ever added.
  const wizard = fs.readFileSync(
    new URL('../src/components/FirmwareWizard/FirmwareWizard.js', import.meta.url), 'utf8');
  // The language switch (src/shell/useLocaleSwitch.js, used by the header's
  // language menu, the tablet drawer and the More sheet).
  const header = fs.readFileSync(
    new URL('../src/shell/useLocaleSwitch.js', import.meta.url), 'utf8');

  // Same stripping rule as the pins above, and for the same reason: the
  // comment directly above the derivation names both phases in prose, so an
  // unstripped match would stay green with the code deleted. The `[^:]`
  // guard keeps `https://` in string literals intact.
  const strip = (text) => text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');


  // beforeunload and the capture-phase click listener are already pinned with
  // the write-lock assertions further down; popstate is the third exit and is new.
  // Matched on the REGISTRATION, not on the word: `popstate` also appears in
  // the handler's name and in removeEventListener, so a substring check stays
  // green with the listener never attached. Verified by mutation.
  assert.match(strip(wizard), /window\.addEventListener\('popstate', \w+\)/,
    'Back/Forward fires popstate and is caught by neither of the other two guards:\n'
    + '      beforeunload does not fire for a history pop, and there is no anchor for\n'
    + '      the click guard to find.');
  assert.match(strip(wizard), /window\.removeEventListener\('popstate', \w+\)/,
    'the popstate listener must be removed on cleanup, or the lock outlives the\n'
    + '      operation it was guarding and traps the user on the page.');
  // The language switcher is not a click on an anchor and fires no unload, so
  // it can only be caught by asking the shared flag.
  assert.match(strip(header), /getDeviceBusyPhase\(\)/,
    'the language switch must consult the device-busy phase before router.replace()');

  for (const locale of ['en', 'pl', 'it', 'de']) {
    const fw = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/FirmwarePage.json`, import.meta.url), 'utf8'));
    const hdr = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/AppShell.json`, import.meta.url), 'utf8'));
    for (const phase of ['write', 'backup']) {
      assert.equal(typeof fw.writeLock?.banner?.[phase], 'string',
        `${locale}: writeLock.banner.${phase} is missing`);
      assert.equal(typeof fw.writeLock?.blocked?.[phase], 'string',
        `${locale}: writeLock.blocked.${phase} is missing`);
      assert.equal(typeof hdr.deviceBusyConfirm?.[phase], 'string',
        `${locale}: deviceBusyConfirm.${phase} is missing`);
    }
    // The two phases have DIFFERENT consequences and must not share copy: an
    // interrupted write can leave the radio unable to start, an interrupted
    // read only costs the backup. Saying otherwise would overstate the risk
    // in one direction and understate it in the other.
    assert.notEqual(fw.writeLock.banner.write, fw.writeLock.banner.backup,
      `${locale}: the write and backup banners must not be identical`);
    assert.notEqual(hdr.deviceBusyConfirm.write, hdr.deviceBusyConfirm.backup,
      `${locale}: the write and backup confirms must not be identical`);
  }
}

{
  // The installer must be reachable from the site chrome. It was added last,
  // after the page had shipped reachable only from the sitemap and the guide
  // articles — a page that flashes firmware is not much use if the only way
  // to it is knowing the URL. One list (src/shell/navConfig.js TOOLS) feeds
  // every surface: the header's Tools menu, the tablet drawer, the phone's
  // More sheet and the footer.
  const strip = (text) => text
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  const nav = strip(fs.readFileSync(new URL('../src/shell/navConfig.js', import.meta.url), 'utf8'));
  const tools = /export const TOOLS = \[([\s\S]*?)\];/.exec(nav);
  assert.ok(tools, 'could not find TOOLS in src/shell/navConfig.js');
  assert.match(tools[1], /key: 'firmware', href: '\/firmware'/, 'TOOLS must list the installer');
  for (const surface of ['AppHeader/AppHeader.js', 'NavDrawer/NavDrawer.js', 'MoreSheet/MoreSheet.js', 'AppFooter/AppFooter.js']) {
    const code = strip(fs.readFileSync(new URL(`../src/shell/${surface}`, import.meta.url), 'utf8'));
    assert.match(code, /\bTOOLS\b[\s\S]*\bTOOLS\b/,
      `${surface} must import AND render TOOLS, or the installer vanishes from that surface`);
  }
  for (const locale of ['en', 'pl', 'it', 'de']) {
    const shell = JSON.parse(fs.readFileSync(
      new URL(`../src/i18n/messages/${locale}/AppShell.json`, import.meta.url), 'utf8'));
    assert.equal(typeof shell.nav?.firmware, 'string', `${locale}: AppShell.nav.firmware is missing`);
  }
}

// ---- the stray-drop guard --------------------------------------------------

{
  // A file dropped anywhere outside the drop zone makes Chromium open it in
  // the tab: the installer unloads, and with it a backup or a write in
  // progress. The wizard's load step is always shown, so while the wizard is
  // mounted the window cancels `dragover` and `drop` in the capture phase
  // (the zone's own React onDrop still runs and reads the file: preventDefault
  // does not stop propagation). Same guard as the RTL-SDR ImportDialog.
  const wizard = fs.readFileSync(
    new URL('../src/components/FirmwareWizard/FirmwareWizard.js', import.meta.url), 'utf8');
  const code = wizard
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
  for (const type of ['dragover', 'drop']) {
    assert.match(code, new RegExp(`window\\.addEventListener\\(\\s*'${type}'\\s*,\\s*\\w+\\s*,\\s*true\\s*\\)`),
      `FirmwareWizard.js must add a window capture listener for '${type}' (third argument true)`);
    assert.match(code, new RegExp(`window\\.removeEventListener\\(\\s*'${type}'\\s*,\\s*\\w+\\s*,\\s*true\\s*\\)`),
      `FirmwareWizard.js must remove its window '${type}' capture listener (same capture flag, or it stays)`);
  }
  assert.match(code, /const cancelStrayDrop\s*=\s*\w+\s*=>\s*\w+\.preventDefault\(\)/,
    'the stray-drop listener must call preventDefault()');

  // WHAT THIS PIN DOES NOT CATCH — read this before trusting it.
  //
  // It reads the component as text. It does not prove that the listeners are
  // added inside an effect with an empty dependency list, that the cleanup
  // is the effect's return value, or that the same function object is passed
  // to add and remove (the regex only requires an identifier in that slot, so
  // two different handlers would pass). Nor does it see the drop zone's own
  // handler still reading the file, or the browser really not navigating.
  // Those are behaviours, and e2e/specs/content/firmware-drop.spec.mjs
  // checks them in a real browser: a synthetic drop outside the zone is
  // default-prevented and the URL stays, a drop on the zone loads the file.
}

console.log('test-firmware.mjs: all assertions passed');
