import { normalizeReleases, parseReleaseVersion } from '@/functions/githubReleases';

const RELEASES_URL = 'https://api.github.com/repos/esp32-si4732/ats-mini/releases';

let pending;

async function load() {
  try {
    const response = await fetch(RELEASES_URL, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'atsminiradio.com build' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const [release] = normalizeReleases(await response.json(), { limit: 1 });
    if (!release || parseReleaseVersion(release.version) === null || !release.publishedAt) return null;
    // A git-describe build (2.45-3-gabc) is its base version.
    return { version: release.version.replace(/-.*$/, ''), publishedAt: release.publishedAt };
  } catch {
    return null;
  }
}

/**
 * The newest official firmware release, read once per build for the static
 * /firmware page. Null when GitHub cannot answer: the page then omits the line
 * and the build still succeeds.
 * @returns {Promise<{ version: string, publishedAt: string } | null>}
 */
export function latestFirmwareRelease() {
  pending ??= load();
  return pending;
}
