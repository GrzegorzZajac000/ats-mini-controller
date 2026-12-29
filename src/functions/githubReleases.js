// Normalizes a GitHub /releases API payload into the shape the firmware
// installer's release picker consumes. Pure transform: no `fetch`, no
// Next.js imports — this file is reached from the plain-Node suite
// (scripts/test-firmware.mjs), same rule as src/functions/firmwareArchive.js's
// header comment.

/**
 * @typedef {{ tag: string, version: string, publishedAt: string, url: string,
 *             assets: { name: string, variant: string|null,
 *                       kind: 'archive'|'ota'|'other', url: string,
 *                       sha256: string|null }[] }} FirmwareRelease
 */

export const RELEASES_LIMIT = 5;

// Prefix, not full match: upstream also publishes git-describe builds
// (e.g. `v2.38-3-g6b81d91`) between tagged releases, with the same
// draft=false/prerelease=false as a tagged release. An end-anchored pattern
// would silently drop those — including, on any given day, the newest
// firmware there is. A non-version tag like `nightly` still fails this.
const VERSION_TAG_RE = /^v?\d+\.\d+/;

// Same variant vocabulary as src/functions/firmwareArchive.js's
// ARCHIVE_ROOT_RE, but deliberately not that pattern: ARCHIVE_ROOT_RE is
// anchored to a directory name with a trailing slash
// (`ats-mini-v2.38-ospi/`) and cannot match an asset filename
// (`ats-mini-v2.38-ospi.zip`). The vocabulary is what the two modules
// share, not the regex.
const ASSET_VARIANT_RE = /ospi|qspi|lilygo-t-embed/;

const OTA_SUFFIX_RE = /-ota\.bin$/;

/**
 * @param {{ name?: unknown, browser_download_url?: unknown }} asset
 * @returns {{ name: string, variant: string|null, kind: 'archive'|'ota'|'other', url: string, sha256: string|null }}
 */
function normalizeAsset(asset) {
  const name = typeof asset?.name === 'string' ? asset.name : '';
  const match = ASSET_VARIANT_RE.exec(name);
  const kind = OTA_SUFFIX_RE.test(name) ? 'ota' : name.endsWith('.zip') ? 'archive' : 'other';
  return {
    name,
    variant: match ? match[0] : null,
    kind,
    url: typeof asset?.browser_download_url === 'string' ? asset.browser_download_url : '',
    // `sha256:<hex>`; null for an asset GitHub has no digest of.
    sha256: /^sha256:([0-9a-f]{64})$/.exec(typeof asset?.digest === 'string' ? asset.digest : '')?.[1] ?? null,
  };
}

/**
 * A release version on the scale the radio reports VER_APP on: 2.42 -> 242.
 * A git-describe build (`2.38-3-g6b81d91`) is its base version, because
 * that is what the firmware built from it reports in its status frame.
 * @param {unknown} version `FirmwareRelease.version`
 * @returns {number|null}
 */
export function parseReleaseVersion(version) {
  const match = typeof version === 'string' ? /^(\d+)\.(\d+)/.exec(version) : null;
  return match ? Number(match[1]) * 100 + Number(match[2]) : null;
}

/**
 * The release with the highest version. On a tie the one listed first
 * wins: GitHub lists newest first, so that is the later publication.
 * @param {FirmwareRelease[]|null|undefined} releases
 * @returns {FirmwareRelease|null}
 */
export function newestRelease(releases) {
  let newest = null;
  let newestVersion = -1;
  for (const release of Array.isArray(releases) ? releases : []) {
    const version = parseReleaseVersion(release?.version);
    if (version !== null && version > newestVersion) {
      newest = release;
      newestVersion = version;
    }
  }
  return newest;
}

/**
 * @param {unknown} json Raw GitHub /releases payload.
 * @param {{ limit?: number }} [opts] Default limit 5.
 * @returns {FirmwareRelease[]}
 */
export function normalizeReleases(json, opts = {}) {
  if (!Array.isArray(json)) return [];
  const limit = opts.limit ?? RELEASES_LIMIT;

  const out = [];
  for (const release of json) {
    if (!release || release.draft || release.prerelease) continue;

    const tag = release.tag_name;
    if (typeof tag !== 'string' || !VERSION_TAG_RE.test(tag)) continue;

    out.push({
      tag,
      version: tag.replace(/^v/, ''),
      publishedAt: release.published_at,
      url: release.html_url,
      assets: Array.isArray(release.assets) ? release.assets.map(normalizeAsset) : [],
    });

    if (out.length >= limit) break;
  }

  return out;
}
