// Cloudflare Realtime TURN credentials. The API key never
// leaves the Worker. A failure falls back to STUN only and says why, so the
// host can warn that mobile guests may not connect. Relative imports only.
import { STUN_ONLY, TURN_TTL_GUEST, TURN_TTL_MAX, TURN_TTL_MIN } from '../protocol.js';

export const TURN_API = 'https://rtc.live.cloudflare.com/v1/turn/keys';
// A stalled TURN API must not block the room's serialized effect chain.
export const TURN_FETCH_TIMEOUT_MS = 8000;
export { STUN_ONLY };

export const clampTtl = ttl => Math.min(TURN_TTL_MAX, Math.max(TURN_TTL_MIN, Math.round(Number(ttl) || TURN_TTL_GUEST)));

/** Browsers block port 53; a non-trickle gather would wait out its timeout on it (Cloudflare's docs). */
export const withoutPort53 = servers => servers
  .map(s => ({ ...s, urls: [].concat(s.urls).filter(u => typeof u === 'string' && !/:53(\?|$)/.test(u)) }))
  .filter(s => s.urls.length > 0);

/** → { iceServers, username, error }; error is null on success. */
export async function mintIceServers({ keyId, token, ttl, fetchImpl = fetch }) {
  if (!keyId || !token) return { iceServers: STUN_ONLY, username: null, error: 'missing-secrets' };
  try {
    const res = await fetchImpl(`${TURN_API}/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: clampTtl(ttl) }),
      signal: AbortSignal.timeout(TURN_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return { iceServers: STUN_ONLY, username: null, error: `http-${res.status}` };
    const body = await res.json();
    const servers = Array.isArray(body?.iceServers) ? withoutPort53(body.iceServers) : [];
    if (servers.length === 0) return { iceServers: STUN_ONLY, username: null, error: 'bad-response' };
    return { iceServers: servers, username: servers.find(s => typeof s.username === 'string')?.username ?? null, error: null };
  } catch {
    return { iceServers: STUN_ONLY, username: null, error: 'network' };
  }
}

/** True when Cloudflare confirmed the revocation (204). */
export async function revokeTurn({ keyId, token, username, fetchImpl = fetch }) {
  if (!keyId || !token || !username) return false;
  try {
    const res = await fetchImpl(`${TURN_API}/${encodeURIComponent(keyId)}/credentials/${encodeURIComponent(username)}/revoke`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(TURN_FETCH_TIMEOUT_MS),
    });
    return res.status === 204 || res.ok;
  } catch {
    return false;
  }
}
