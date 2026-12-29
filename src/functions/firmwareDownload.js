import { newestRelease } from './githubReleases.js';

// The installer's "Download and load": picks the archive that fits the radio,
// fetches it through this site (firmwareFile.js says why) and checks it
// against the SHA-256 GitHub publishes. No checksum, no one-click download.

const SHA256 = /^[0-9a-f]{64}$/;

class DownloadError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** The archive of `release` built for `variant`, with a checksum, or null. */
export function fetchableAsset(release, variant) {
  if (!variant) return null;
  return release?.assets?.find(a => a.kind === 'archive' && a.variant === variant && SHA256.test(a.sha256 ?? '')) ?? null;
}

/** The newest release this radio can take in one press: `{ release, asset }`, or null. */
export function recommendedDownload(releases, variant) {
  const candidates = (releases ?? []).filter(r => fetchableAsset(r, variant));
  const release = newestRelease(candidates);
  return release ? { release, asset: fetchableAsset(release, variant) } : null;
}

/**
 * @returns {Promise<File>} the archive, verified.
 * @throws an Error with `code` DOWNLOAD_FAILED or CHECKSUM_MISMATCH.
 */
export async function downloadFirmware({ release, asset }, { fetchImpl = fetch, timeoutMs = 60_000 } = {}) {
  let bytes;
  try {
    const res = await fetchImpl(`/api/firmware-file/${release.tag}/${asset.name}`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    bytes = await res.arrayBuffer();
  } catch (err) {
    throw new DownloadError('DOWNLOAD_FAILED', `${asset.name}: ${err?.message || err}`);
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
  if (hex !== asset.sha256) throw new DownloadError('CHECKSUM_MISMATCH', `${asset.name}: sha256 ${hex}, expected ${asset.sha256}`);
  return new File([bytes], asset.name, { type: 'application/zip' });
}
