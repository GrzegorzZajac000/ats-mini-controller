import { getCloudflareContext } from '@opennextjs/cloudflare';

// The KV binding lives on the Cloudflare context, not process.env. Returns null
// when unavailable (e.g. `next dev`/build without a local namespace) so callers
// degrade gracefully instead of throwing.
export function getGearKv() {
  try {
    return getCloudflareContext().env?.GEAR_SNAPSHOT ?? null;
  } catch {
    return null;
  }
}
