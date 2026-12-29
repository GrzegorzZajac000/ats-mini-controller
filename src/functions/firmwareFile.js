// GET /api/firmware-file/<tag>/<name>: one official ATS Mini release archive,
// passed through from GitHub. GitHub's download host sends no CORS headers, so
// the installer cannot fetch the file from the page itself.
//
// Not a general proxy: the only addresses it can reach are the firmware
// project's own release archives, spelled exactly as the project names them.
// The page checks the SHA-256 GitHub publishes for the file (firmwareDownload.js),
// so a wrong or cut answer never reaches a radio.
//
// Answered by worker.ts before OpenNext starts; the Next route of the same path
// serves `next dev`. Plain module, no imports: worker.ts imports it relatively.

export const FIRMWARE_FILE_PATH = '/api/firmware-file/';
const FILE = /^\/api\/firmware-file\/(v\d{1,3}\.\d{1,3}(?:-\d{1,4}-g[0-9a-f]{7,40})?)\/(ats-mini-\1-(?:ospi|qspi)\.zip)$/;
const RELEASES = 'https://github.com/esp32-si4732/ats-mini/releases/download/';
// A tagged file never changes; a build between tags is deleted, not edited.
const CACHE_CONTROL = 'public, max-age=86400';
// The archives are ~2.5 MB. Far above that it is not one of them.
const MAX_BYTES = 20 * 1024 * 1024;

const plain = (text, status) => new Response(text, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

/** The answer for a request under FIRMWARE_FILE_PATH, or null for any other. */
export async function firmwareFileResponse(request, { cache = null, waitUntil = () => {}, fetchImpl = fetch } = {}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(FIRMWARE_FILE_PATH)) return null;
  if (request.method !== 'GET') return plain('Method not allowed', 405);
  // For this site's installer, not a mirror for others.
  if (request.headers.get('sec-fetch-site') === 'cross-site') return plain('Forbidden', 403);
  const match = FILE.exec(url.pathname);
  if (!match) return plain('Not found', 404);
  const [, tag, name] = match;

  // Without the query, or a random one would make a new entry each time.
  const key = new Request(`${url.origin}${url.pathname}`);
  const hit = await cache?.match(key).catch(() => null);
  if (hit) return hit;

  let upstream;
  try {
    upstream = await fetchImpl(`${RELEASES}${tag}/${name}`, { headers: { 'User-Agent': 'ATS Mini Controller' }, signal: AbortSignal.timeout(30_000) });
  } catch {
    return plain('Upstream unreachable', 502);
  }
  if (!upstream.ok) return plain('Upstream refused', upstream.status === 404 ? 404 : 502);
  const length = upstream.headers.get('content-length');
  if (Number(length) > MAX_BYTES) return plain('Unexpected size', 502);

  const response = new Response(upstream.body, {
    headers: {
      'Content-Type': 'application/zip',
      ...(length ? { 'Content-Length': length } : {}),
      'Cache-Control': CACHE_CONTROL,
      'X-Content-Type-Options': 'nosniff',
    },
  });
  if (cache) {
    const copy = response.clone();
    waitUntil(Promise.resolve().then(() => cache.put(key, copy)).catch(() => {}));
  }
  return response;
}
