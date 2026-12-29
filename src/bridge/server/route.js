// /api/bridge/room/<roomId>?role=host|guest → the room's BridgeRoom Durable
// Object. worker.ts calls this before OpenNext; null means
// "not a bridge path". Relative imports only.
import { ROOM_ID_RE } from '../protocol.js';
import { SITE_URL } from '../../const/site.js';

export const BRIDGE_PREFIX = '/api/bridge/';
export const PRODUCTION_ORIGIN = new URL(SITE_URL).origin;
const ROOM_PATH = new RegExp(`^/api/bridge/room/(${ROOM_ID_RE.source.slice(1, -1)})$`);
const DEV_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/;

/** Production origin always; localhost only when the Worker runs with BRIDGE_DEV=1 (.dev.vars). */
export function originAllowed(origin, env) {
  if (origin === PRODUCTION_ORIGIN) return true;
  return env?.BRIDGE_DEV === '1' && DEV_ORIGIN.test(origin ?? '');
}

export async function handleBridgeRequest(request, env) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(BRIDGE_PREFIX)) return null;
  const match = url.pathname.match(ROOM_PATH);
  if (!match) return new Response('Not found', { status: 404 });
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return new Response('Expected a WebSocket upgrade', { status: 426 });
  if (!originAllowed(request.headers.get('Origin'), env)) return new Response('Forbidden', { status: 403 });
  const role = url.searchParams.get('role');
  if (role !== 'host' && role !== 'guest') return new Response('Unknown role', { status: 400 });
  if (!env?.BRIDGE_ROOM) return new Response('Sharing is not configured', { status: 503 });
  return env.BRIDGE_ROOM.get(env.BRIDGE_ROOM.idFromName(match[1])).fetch(request);
}
