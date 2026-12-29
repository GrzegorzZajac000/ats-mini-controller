// Parses an ATS Mini firmware release archive (the .zip a user downloads
// from GitHub Releases and drops into the page) into its four flashable
// images plus an optional changelog.
//
// This is the installer's safety boundary: the three firmware variants
// (OSPI, QSPI, T-Embed) ship byte-identical bootloaders and partition
// tables, and their esp_app_desc carries the Arduino core's own version,
// not the firmware's. The archive's root directory name is the ONLY place
// variant and version are recoverable — get this wrong and the app can
// write a firmware image the radio cannot run.
//
// Relative imports with an explicit `.js` extension: this file is reached
// from the plain-Node suite (scripts/test-firmware.mjs) — see
// src/devices/registry.js's header comment for the same rule elsewhere.
import { readCentralDirectory, readEntryData } from './zipReader.js';

// The version capture is deliberately greedy (`.+`, not `\d+\.\d+`): a
// tagged release looks like `v2.38`, but firmware built between tags (a CI
// build off `main`) is published under a `git describe` tag such as
// `v2.38-3-g6b81d91` — confirmed against a real release published
// 2026-09-11 (esp32-si4732/ats-mini tag v2.38-3-g6b81d91, archive root
// `ats-mini-v2.38-3-g6b81d91-ospi/`). Greedy `.+` backtracking against the
// anchored `-(variant)/$` suffix always finds the longest possible version
// capture — i.e. splits on the LAST `-variant` segment — which is exactly
// right even though the git-describe version itself contains hyphens.
export const ARCHIVE_ROOT_RE = /^ats-mini-v(.+)-(ospi|qspi|lilygo-t-embed)\/$/;

const REQUIRED_FILES = Object.freeze({
  bootloader: 'ats-mini.ino.bootloader.bin',
  partitions: 'ats-mini.ino.partitions.bin',
  app: 'ats-mini.ino.bin',
  merged: 'ats-mini.ino.merged.bin',
});

const CHANGELOG_NAME = 'CHANGELOG.md';

// The otadata reset for 0xe000 (see flashPlan.js). Every official release
// ships it; optional so a hand-made archive without it still installs.
const BOOT_APP0_NAME = 'boot_app0.bin';

export class FirmwareArchiveError extends Error {
  /** @param {string} message @param {string} code */
  constructor(message, code) {
    super(message);
    this.name = 'FirmwareArchiveError';
    this.code = code;
  }
}

// Metadata macOS adds when a user re-compresses an unpacked release (Safari
// unpacks downloaded .zip files by default): `.DS_Store` folder-view files and
// AppleDouble `._name` shadows, which Finder collects under `__MACOSX/` and
// other macOS tools leave beside the file they belong to. They carry no
// firmware and are never flashed, but at the top level they read as a second
// root (MULTIPLE_ROOTS). The release folder itself keeps its name and its
// files byte for byte, so the variant is still read from the one real root.
const MAC_METADATA_RE = /^__MACOSX\/|(?:^|\/)(?:\.DS_Store|\._[^/]*)$/;

/**
 * @typedef {{ version: string, variant: 'ospi'|'qspi'|'lilygo-t-embed',
 *             files: { bootloader: Uint8Array, partitions: Uint8Array,
 *                      app: Uint8Array, merged: Uint8Array,
 *                      bootApp0: Uint8Array|null },
 *             changelog: string|null }} FirmwareArchive
 */

/**
 * Finds the single top-level directory shared by every entry's name and
 * validates it against ARCHIVE_ROOT_RE. Ambiguous or absent roots are
 * refused rather than guessed at.
 *
 * A slash-less entry (no directory prefix) is recorded as the `null`
 * sentinel rather than throwing immediately: a valid archive can carry a
 * stray top-level file (e.g. a README) alongside its real root directory,
 * and that is a MULTIPLE_ROOTS situation (the top-level namespace is not
 * unambiguously one folder), not a "this archive has no root at all"
 * situation — the two produce different, and differently worded, UI copy.
 * @param {import('./zipReader.js').ZipEntry[]} entries
 * @returns {string} the root directory name, including its trailing slash
 */
function findRoot(entries) {
  const roots = new Set();
  for (const entry of entries) {
    const slash = entry.name.indexOf('/');
    roots.add(slash === -1 ? null : entry.name.slice(0, slash + 1));
  }

  if (roots.size > 1) {
    throw new FirmwareArchiveError(`Archive has ${roots.size} top-level folders; expected exactly one.`, 'MULTIPLE_ROOTS');
  }

  const [root] = roots;
  if (root == null) { // also an archive with no entries left
    throw new FirmwareArchiveError('Archive has no root directory; expected a single top-level folder.', 'NO_ROOT_DIR');
  }

  return root;
}

/**
 * @param {ArrayBuffer|Uint8Array} buffer
 * @returns {Promise<FirmwareArchive>}
 */
export async function parseFirmwareArchive(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const entries = readCentralDirectory(bytes).filter((entry) => !MAC_METADATA_RE.test(entry.name));

  const root = findRoot(entries);
  const match = ARCHIVE_ROOT_RE.exec(root);
  if (!match) {
    throw new FirmwareArchiveError(`Unrecognised archive root directory "${root}"; expected to match ${ARCHIVE_ROOT_RE}.`, 'UNRECOGNISED_ROOT');
  }
  const [, version, variant] = match;

  // A ZIP central directory is a LIST, not a map: nothing in the format
  // forbids two entries with the same name, and a `Map.set` loop silently
  // resolves that last-wins. Append a second `ats-mini.ino.bin` after the
  // good one and every ZIP tool still lists both, while the one that gets
  // FLASHED is the appended one — "the file you inspected is not the file
  // that gets written", inside the module this installer treats as its
  // safety boundary. Refuse instead; there is no reading of a duplicate that
  // makes an archive more trustworthy.
  //
  // Duplicate DIRECTORY entries are refused on the same terms. They carry no
  // data, so nothing is written either way, but an archive with two of them
  // is not a release asset and this parser's whole job is to decline
  // archives it cannot account for.
  const byRelativeName = new Map();
  for (const entry of entries) {
    if (entry.name === root) continue; // the root directory entry itself
    const relativeName = entry.name.slice(root.length);
    if (byRelativeName.has(relativeName)) {
      throw new FirmwareArchiveError(`Archive contains "${entry.name}" more than once; refusing to guess which copy is the real one.`, 'DUPLICATE_FILE');
    }
    byRelativeName.set(relativeName, entry);
  }

  /** @type {Record<string, Uint8Array>} */
  const files = {};
  for (const [key, fileName] of Object.entries(REQUIRED_FILES)) {
    const entry = byRelativeName.get(fileName);
    if (!entry) {
      throw new FirmwareArchiveError(`Archive is missing required file "${fileName}".`, 'MISSING_FILE');
    }
    files[key] = await readEntryData(bytes, entry);
  }

  const bootApp0Entry = byRelativeName.get(BOOT_APP0_NAME);
  files.bootApp0 = bootApp0Entry ? await readEntryData(bytes, bootApp0Entry) : null;

  let changelog = null;
  const changelogEntry = byRelativeName.get(CHANGELOG_NAME);
  if (changelogEntry) {
    const changelogBytes = await readEntryData(bytes, changelogEntry);
    changelog = new TextDecoder('utf-8').decode(changelogBytes);
  }

  return {
    version,
    variant,
    files: /** @type {FirmwareArchive['files']} */ (files),
    changelog,
  };
}
